import { PDFDocument } from "@cantoo/pdf-lib";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

// The suite runs with EMAIL_BACKEND=none, which enqueues no event notice at all; the preferences case turns mail on.
const mail = vi.hoisted(() => ({ off: true }));
vi.mock("@/lib/config/env", async (original) => ({
  ...(await original<typeof import("@/lib/config/env")>()),
  mailIsOff: () => mail.off,
}));
import {
  acceptConsent,
  completeCeremony,
  declineCeremony,
  insertField,
  loadCeremony,
  recordViewed,
} from "@/lib/ceremony/actions";
import { truncateAll } from "@codefox/shared/testing/truncate.ts";
import { db, sql } from "@/lib/db/client";
import { jobOutbox, notificationPreferences, notifications, users } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient, type RecipientRow } from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";
import { newId } from "@/lib/ids";
import { listNotifications, markRead, unreadCount } from "./service";
import { applyPreferences, preferencesOf } from "./topics";

/**
 * The in-app notification feed against the REAL ceremony and document
 * services (migration 0020). Fan-out is owner + active admins; each is a
 * snapshot row. These tests drive a genuine sign/complete/decline and assert
 * the rows land, then exercise the read helpers.
 */

const meta = { ip: "203.0.113.5", userAgent: "vitest" };
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

// The feed is instance-global fan-out (owner + admins); scrub every table so
// tests never see each other's rows. Only the migration ledger is kept: no
// Corsac migration seeds rows a test relies on.
// Through the owner in the `corsac_app` run (CORSAC_TEST_OWNER_DATABASE_URL): TRUNCATE is exactly what the runtime
// login may not do. Unset, the suite's own connection, as before.
const ownerUrl = process.env.CORSAC_TEST_OWNER_DATABASE_URL;
const resetSql = ownerUrl ? postgres(ownerUrl, { max: 1, onnotice: () => {} }) : null;
afterEach(async () => {
  await truncateAll(resetSql ?? sql, { keep: ["schema_migrations"] });
});
afterAll(async () => {
  await resetSql?.end({ timeout: 5 });
});

async function makeAdmin(tag: string): Promise<string> {
  const id = newId("usr");
  await db.insert(users).values({ id, email: `${tag}-${id}@x.com`, name: `Admin ${tag}`, role: "admin" });
  return id;
}

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

let fieldSlot = 0;
async function makeSentDoc(ownerId: string, title: string): Promise<string> {
  const { id } = await createDocument(db, {
    ownerId,
    title,
    pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
  });
  return id;
}

async function addSignerWithField(docId: string, name: string): Promise<RecipientRow> {
  const r = await addRecipient(db, docId, {
    name,
    email: `${name.toLowerCase()}-${docId}@x.com`,
    role: "signer",
  });
  const y = 0.05 + 0.06 * (fieldSlot++ % 15);
  await addField(db, docId, {
    recipientId: r.id,
    type: "signature",
    page: 1,
    x: 0.1,
    y,
    w: 0.25,
    h: 0.05,
    required: true,
  });
  return r;
}

async function signThrough(r: RecipientRow): Promise<void> {
  const token = r.signingToken!;
  const state = await loadCeremony(db, token);
  await recordViewed(db, token, meta);
  await acceptConsent(db, token, meta);
  const own = state.kind === "active" ? state.fields.filter((f) => f.recipientId === r.id) : [];
  for (const f of own)
    await insertField(db, token, { fieldId: f.id, signaturePng: PNG_1PX, signatureMode: "type" }, meta);
  await completeCeremony(db, token, meta);
}

async function feedFor(userId: string) {
  return db.select().from(notifications).where(eq(notifications.userId, userId));
}

describe("notifications feed", () => {
  it("a signature and completion each raise a snapshot row for the owner", async () => {
    const owner = await makeAdmin("owner");
    const docId = await makeSentDoc(owner, "Mutual NDA");
    const signer = await addSignerWithField(docId, "Ellis");
    await sendDocument(db, docId);

    await signThrough(signer);

    const rows = await feedFor(owner);
    const events = rows.map((r) => r.event).sort();
    expect(events).toEqual(["document.completed", "recipient.signed"]);

    const signed = rows.find((r) => r.event === "recipient.signed")!;
    expect(signed.actorName).toBe("Ellis");
    expect(signed.documentTitle).toBe("Mutual NDA");
    expect(signed.documentId).toBe(docId);
    expect(signed.readAt).toBeNull();

    const completed = rows.find((r) => r.event === "document.completed")!;
    expect(completed.actorName).toBeNull();
  });

  it("fans out to every active manager, not just the owner; deactivated managers are skipped", async () => {
    const owner = await makeAdmin("owner");
    const otherAdmin = await makeAdmin("other");
    const goneAdmin = await makeAdmin("gone");
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, goneAdmin));

    const docId = await makeSentDoc(owner, "Team SOW");
    const signer = await addSignerWithField(docId, "Mensah");
    await sendDocument(db, docId);
    await signThrough(signer);

    expect((await feedFor(owner)).length).toBe(2); // signed + completed
    expect((await feedFor(otherAdmin)).length).toBe(2);
    expect((await feedFor(goneAdmin)).length).toBe(0);
  });

  it("a decline raises a recipient.declined row naming the decliner", async () => {
    const owner = await makeAdmin("owner");
    const docId = await makeSentDoc(owner, "Contract X");
    const signer = await addSignerWithField(docId, "Cara");
    await sendDocument(db, docId);

    const token = signer.signingToken!;
    await recordViewed(db, token, meta);
    await acceptConsent(db, token, meta);
    await declineCeremony(db, token, { reason: "not this quarter" }, meta);

    const rows = await feedFor(owner);
    expect(rows.map((r) => r.event)).toEqual(["recipient.declined"]);
    expect(rows[0]!.actorName).toBe("Cara");
    expect(rows[0]!.documentTitle).toBe("Contract X");
  });

  it("read helpers: unreadCount, markRead(ids), markRead(all) are user-scoped", async () => {
    const owner = await makeAdmin("owner");
    const docId = await makeSentDoc(owner, "Readable");
    const signer = await addSignerWithField(docId, "Dana");
    await sendDocument(db, docId);
    await signThrough(signer); // 2 rows: signed + completed

    expect(await unreadCount(db, owner)).toBe(2);

    const [first, second] = await listNotifications(db, owner, { limit: 10 });
    expect(await markRead(db, owner, [first!.id])).toBe(1);
    expect(await unreadCount(db, owner)).toBe(1);

    // Re-marking the same row is a no-op (already read).
    expect(await markRead(db, owner, [first!.id])).toBe(0);

    // A foreign id belonging to nobody in this user's set flips nothing.
    expect(await markRead(db, owner, ["ntf_does_not_exist"])).toBe(0);
    expect(second!.readAt).toBeNull();

    // Mark-all clears the rest.
    expect(await markRead(db, owner)).toBe(1);
    expect(await unreadCount(db, owner)).toBe(0);
  });
});

describe("notification preferences (0040)", () => {
  async function choose(userId: string, topic: string, inbox: boolean, emailWhen: "now" | "off") {
    await db.insert(notificationPreferences).values({ userId, topic, inbox, emailWhen });
  }

  async function eventNotices() {
    const jobs = await db.select().from(jobOutbox).where(eq(jobOutbox.kind, "email.send"));
    return jobs
      .map((j) => j.payload as { to: string; emailType: string; subject: string })
      .filter((p) => p.emailType === "event_notice");
  }

  afterEach(() => {
    mail.off = true;
  });

  it("applyPreferences stores a change and a second change to the same topic keeps the other half", async () => {
    const me = await makeAdmin("me");
    expect((await preferencesOf(db, me, true)).topics.every((t) => t.email === "off" && t.inbox === true && !t.own)).toBe(true);
    await applyPreferences(db, me, { email: { declined: "now" }, inbox: {} });
    await applyPreferences(db, me, { email: {}, inbox: { declined: false } });
    const declined = (await preferencesOf(db, me, true)).topics.find((t) => t.id === "declined")!;
    expect(declined).toMatchObject({ email: "now", inbox: false, own: true });
    const rows = await db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, me));
    expect(rows.map((r) => [r.topic, r.inbox, r.emailWhen])).toEqual([["declined", false, "now"]]);
  });

  it("a topic switched off writes no feed row for that person; everyone else is unchanged", async () => {
    const owner = await makeAdmin("owner");
    const other = await makeAdmin("other");
    await choose(other, "signed", false, "off");
    const docId = await makeSentDoc(owner, "Quiet NDA");
    const signer = await addSignerWithField(docId, "Iris");
    await sendDocument(db, docId);
    await signThrough(signer);

    expect((await feedFor(other)).map((r) => r.event)).toEqual(["document.completed"]);
    expect((await feedFor(owner)).map((r) => r.event).sort()).toEqual(["document.completed", "recipient.signed"]);
  });

  it("email at once enqueues a notice with the event, never to the owner, and nothing while mail is off", async () => {
    const owner = await makeAdmin("owner");
    const other = await makeAdmin("other");
    await choose(owner, "signed", true, "now");
    await choose(other, "signed", true, "now");

    const quietDoc = await makeSentDoc(owner, "Mail Off");
    const quietSigner = await addSignerWithField(quietDoc, "Noor");
    await sendDocument(db, quietDoc);
    await signThrough(quietSigner);
    expect(await eventNotices()).toEqual([]);

    mail.off = false;
    const docId = await makeSentDoc(owner, "Mail On");
    const signer = await addSignerWithField(docId, "Omar");
    await sendDocument(db, docId);
    await signThrough(signer);

    const [otherUser] = await db.select().from(users).where(eq(users.id, other));
    const notices = await eventNotices();
    expect(notices.map((n) => [n.to, n.subject])).toEqual([[otherUser!.email, "Omar signed: Mail On"]]);
  });
});

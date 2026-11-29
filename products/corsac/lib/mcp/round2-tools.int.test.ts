import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "@cantoo/pdf-lib";
import { and, eq, inArray } from "drizzle-orm";
import { createApiKey, verifyBearer, type ApiKeyRow } from "@/lib/api/keys";
import { db } from "@/lib/db/client";
import { accessLog, apiKeys, auditEvents, documents, recipients, users } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient, getRecipient } from "@/lib/documents/recipients";
import { createDocument, getDocument, sendDocument } from "@/lib/documents/service";
import { newId } from "@/lib/ids";
import { callTool } from "./tools";

/**
 * Round 2's tools against a scratch database — for each: the owner rule (a
 * stranger's call reads as not found and names where ids come from), the happy
 * path through the real service, and the refusal text naming the next step.
 * The refusal grammar is asserted on its two fixed tails: a validation slip
 * says "Nothing was changed: correct the argument", a dead end says "Calling
 * again without changing anything will not help".
 */

let owner: ApiKeyRow;
let stranger: ApiKeyRow;
let admin: ApiKeyRow;
const created: string[] = [];

async function makeUser(role: "admin" | "member") {
  const id = newId("usr");
  await db
    .insert(users)
    .values({ id, email: `r2-${id}@test.local`, name: `Round2 ${role}`, role, passwordHash: "x" });
  created.push(id);
  const { key } = await createApiKey(db, { label: `r2-${role}`, createdBy: id });
  const verified = await verifyBearer(db, key);
  if (!verified.ok) throw new Error("fresh key did not verify");
  return verified.row;
}

async function makeDoc(opts: { title?: string; kind?: "document" | "template"; pdf?: Buffer } = {}) {
  let bytes = opts.pdf;
  if (!bytes) {
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]);
    bytes = Buffer.from(await pdf.save());
  }
  const { id } = await createDocument(db, {
    ownerId: owner.createdBy,
    title: opts.title ?? "Round 2 doc",
    kind: opts.kind,
    pdf: { bytes, filename: "r2.pdf" },
  });
  return id;
}

async function pendingDoc() {
  const id = await makeDoc();
  const signer = await addRecipient(db, id, { name: "Ada", email: `ada-${id}@test.local`, role: "signer" });
  await addField(db, id, { recipientId: signer.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05, required: true });
  await sendDocument(db, id);
  return { id, signer };
}

const text = (r: { content: { text: string }[] }) => r.content.map((c) => c.text).join("\n");
const json = <T = Record<string, unknown>>(r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text) as T;
const FIX_ARG = "Nothing was changed: correct the argument and call again.";
const DEAD_END = "Calling again without changing anything will not help.";

beforeAll(async () => {
  owner = await makeUser("member");
  stranger = await makeUser("member");
  admin = await makeUser("admin");
});

afterAll(async () => {
  await db.update(documents).set({ ownerId: null }).where(inArray(documents.ownerId, created));
  await db.delete(apiKeys).where(inArray(apiKeys.createdBy, created));
  await db.delete(users).where(inArray(users.id, created));
});

describe("update_recipient", () => {
  it("fixes a draft recipient in place without emailing anyone; refuses a stranger", async () => {
    const id = await makeDoc();
    const r = await addRecipient(db, id, { name: "Ada Lovelce", email: `typo-${id}@test.lcoal`, role: "signer" });

    const theirs = await callTool(stranger, "update_recipient", { recipient_id: r.id, name: "x" });
    expect(theirs.isError).toBe(true);
    expect(text(theirs)).toContain("Recipient not found");
    expect(text(theirs)).toContain("get_document");
    expect(text(theirs)).toContain(DEAD_END);

    const res = await callTool(owner, "update_recipient", {
      recipient_id: r.id,
      name: "Ada Lovelace",
      email: `ada-${id}@test.local`,
    });
    expect(res.isError).toBeUndefined();
    const body = json<{ recipient: { name: string; email: string }; changed: boolean; reinvited: boolean }>(res);
    expect(body.recipient).toMatchObject({ name: "Ada Lovelace", email: `ada-${id}@test.local` });
    expect(body).toMatchObject({ changed: true, reinvited: false });

    // Same values again: idempotent, nothing changes.
    const again = json<{ changed: boolean }>(
      await callTool(owner, "update_recipient", { recipient_id: r.id, name: "Ada Lovelace" }),
    );
    expect(again.changed).toBe(false);
  });

  it("re-invites an unviewed pending signer (token rotated, audited); refuses one who has viewed", async () => {
    const { id, signer } = await pendingDoc();
    const res = json<{ reinvited: boolean; next: string }>(
      await callTool(owner, "update_recipient", { recipient_id: signer.id, email: `ada2-${id}@test.local` }),
    );
    expect(res.reinvited).toBe(true);
    // The int env has no mail backend, so it must not claim a fresh email went out.
    expect(res.next).toContain("nobody was emailed");
    const after = (await getRecipient(db, signer.id))!;
    expect(after.signingToken).not.toBe(signer.signingToken);
    const events = await db
      .select({ type: auditEvents.type })
      .from(auditEvents)
      .where(and(eq(auditEvents.documentId, id), eq(auditEvents.type, "recipient_updated")));
    expect(events).toHaveLength(1);

    await db.update(recipients).set({ viewedAt: new Date() }).where(eq(recipients.id, signer.id));
    const refused = await callTool(owner, "update_recipient", { recipient_id: signer.id, name: "Ada L" });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("void_document");
    expect(text(refused)).toContain(DEAD_END);
  });

  it("validates before touching anything, and says which values to pass", async () => {
    const id = await makeDoc();
    const r = await addRecipient(db, id, { name: "Bo", email: `bo-${id}@test.local`, role: "cc" });
    const none = await callTool(owner, "update_recipient", { recipient_id: r.id });
    expect(text(none)).toContain("Pass name, email or both");
    expect(text(none)).toContain(FIX_ARG);
    const bad = await callTool(owner, "update_recipient", { recipient_id: r.id, email: "not-an-email" });
    expect(text(bad)).toContain("is not a valid email address");
    expect((await getRecipient(db, r.id))!.email).toBe(`bo-${id}@test.local`);
  });
});

describe("get_audit_log", () => {
  it("pages the owner's chain, logs the egress, and hides another owner's", async () => {
    const { id } = await pendingDoc();
    expect(text(await callTool(stranger, "get_audit_log", { document_id: id }))).toContain("Document not found");

    const first = json<{
      chainOk: boolean;
      total: number;
      nextOffset?: number;
      events: { seq: number; type: string; payload: unknown; canonicalBytes?: string }[];
    }>(await callTool(owner, "get_audit_log", { document_id: id, limit: 1 }));
    expect(first.chainOk).toBe(true);
    expect(first.total).toBeGreaterThanOrEqual(2); // created + sent
    expect(first.events).toHaveLength(1);
    expect(first.events[0]).toMatchObject({ seq: 1, type: "created" });
    expect(first.events[0]!.canonicalBytes).toBeUndefined();
    expect(first.nextOffset).toBe(1);

    const last = json<{ nextOffset?: number; events: { canonicalBytes?: string }[] }>(
      await callTool(owner, "get_audit_log", { document_id: id, offset: first.total - 1, include_canonical: true }),
    );
    expect(last.nextOffset).toBeUndefined();
    expect(last.events[0]!.canonicalBytes).toMatch(/^[A-Za-z0-9+/=]+$/);

    const egress = await db.select().from(accessLog).where(eq(accessLog.documentId, id));
    expect(egress.length).toBeGreaterThanOrEqual(2);
    expect(egress[0]!.userAgent).toBe(`mcp csk:${owner.id}`);
  });

  it("refuses a wrong-typed flag and an out-of-range page with the accepted values", async () => {
    const id = await makeDoc();
    expect(text(await callTool(owner, "get_audit_log", { document_id: id, include_canonical: "yes" }))).toContain(
      "must be a boolean",
    );
    const big = await callTool(owner, "get_audit_log", { document_id: id, limit: 500 });
    expect(text(big)).toContain("between 1 and 100");
    expect(text(big)).toContain(FIX_ARG);
  });
});

describe("create_document_link", () => {
  it("creates once, then returns the same URL; expiry changes keep it; refuses a stranger", async () => {
    const id = await makeDoc();
    expect(text(await callTool(stranger, "create_document_link", { document_id: id }))).toContain(
      "Document not found",
    );
    const a = json<{ url: string; created: boolean; expiresAt: string | null }>(
      await callTool(owner, "create_document_link", { document_id: id }),
    );
    expect(a.created).toBe(true);
    expect(a.url).toMatch(/\/l\/[A-Za-z0-9_-]+$/);
    expect(a.expiresAt).toBeNull();

    const when = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const b = json<{ url: string; created: boolean; expiresAt: string | null }>(
      await callTool(owner, "create_document_link", { document_id: id, expires_at: when }),
    );
    expect(b).toMatchObject({ url: a.url, created: false, expiresAt: when });
    expect((await getDocument(db, id))!.linkExpiresAt?.toISOString()).toBe(when);

    // Rotating is two deliberate calls.
    await callTool(owner, "revoke_document_link", { document_id: id, confirm: id });
    const c = json<{ url: string; created: boolean }>(await callTool(owner, "create_document_link", { document_id: id }));
    expect(c.created).toBe(true);
    expect(c.url).not.toBe(a.url);
  });

  it("refuses a past or malformed expiry with the accepted format", async () => {
    const id = await makeDoc();
    const past = await callTool(owner, "create_document_link", { document_id: id, expires_at: "2000-01-01T00:00:00Z" });
    expect(text(past)).toContain("must be in the future");
    const junk = await callTool(owner, "create_document_link", { document_id: id, expires_at: "next week" });
    expect(text(junk)).toContain("ISO-8601");
    expect(text(junk)).toContain(FIX_ARG);
    expect((await getDocument(db, id))!.linkToken).toBeNull();
  });
});

describe("create_template_direct_link", () => {
  it("needs exactly one signer role, then mints once; revoke clears it", async () => {
    const tpl = await makeDoc({ title: "R2 template", kind: "template" });
    expect(text(await callTool(stranger, "create_template_direct_link", { template_id: tpl }))).toContain(
      "Template not found",
    );
    const empty = await callTool(owner, "create_template_direct_link", { template_id: tpl });
    expect(empty.isError).toBe(true);
    expect(text(empty)).toContain("exactly one signer role");
    expect(text(empty)).toContain("get_template");

    await addRecipient(db, tpl, { name: "Client", email: "client@test.local", role: "signer", roleName: "Client" });
    const a = json<{ url: string; slug: string; created: boolean }>(
      await callTool(owner, "create_template_direct_link", { template_id: tpl }),
    );
    expect(a.created).toBe(true);
    expect(a.url).toMatch(new RegExp(`/s/${a.slug}$`));
    const b = json<{ url: string; created: boolean }>(
      await callTool(owner, "create_template_direct_link", { template_id: tpl }),
    );
    expect(b).toMatchObject({ url: a.url, created: false });

    const revoked = json<{ hadLink: boolean }>(
      await callTool(owner, "revoke_template_direct_link", { template_id: tpl, confirm: tpl }),
    );
    expect(revoked.hadLink).toBe(true);
    expect((await getDocument(db, tpl))!.directLinkSlug).toBeNull();
    const again = json<{ hadLink: boolean }>(
      await callTool(owner, "revoke_template_direct_link", { template_id: tpl, confirm: tpl }),
    );
    expect(again.hadLink).toBe(false);
  });
});

describe("update_send_settings", () => {
  it("sets deadline and reminders on a draft and reports them back (get_document agrees)", async () => {
    const id = await makeDoc();
    expect(text(await callTool(stranger, "update_send_settings", { document_id: id, reminder_cap: 2 }))).toContain(
      "not found",
    );
    const when = new Date(Date.now() + 14 * 86_400_000).toISOString();
    const res = json<{ sendSettings: Record<string, unknown> }>(
      await callTool(owner, "update_send_settings", {
        document_id: id,
        expires_at: when,
        reminder_cadence_days: 2,
        reminder_cap: 3,
        email_subject: "Please sign",
      }),
    );
    expect(res.sendSettings).toMatchObject({
      expiresAt: when,
      reminderCadenceDays: 2,
      reminderCap: 3,
      emailSubject: "Please sign",
      ordering: "parallel",
    });
    const doc = json<{ sendSettings: Record<string, unknown> }>(
      await callTool(owner, "get_document", { document_id: id }),
    );
    expect(doc.sendSettings).toMatchObject({ reminderCadenceDays: 2, reminderCap: 3 });

    // null goes back to the instance default.
    const reset = json<{ sendSettings: Record<string, unknown> }>(
      await callTool(owner, "update_send_settings", { document_id: id, reminder_cap: null }),
    );
    expect(reset.sendSettings.reminderCap).toBeNull();
  });

  it("signers_may_delegate defaults off, turns on, and refuses a non-boolean", async () => {
    const id = await makeDoc();
    const initial = json<{ sendSettings: Record<string, unknown> }>(
      await callTool(owner, "get_document", { document_id: id }),
    );
    expect(initial.sendSettings.signersMayDelegate).toBe(false);
    const on = json<{ sendSettings: Record<string, unknown> }>(
      await callTool(owner, "update_send_settings", { document_id: id, signers_may_delegate: true }),
    );
    expect(on.sendSettings.signersMayDelegate).toBe(true);
    expect(
      text(await callTool(owner, "update_send_settings", { document_id: id, signers_may_delegate: "yes" })),
    ).toContain("signers_may_delegate");
  });

  it("refuses bad values with the accepted ones, and a sent document with the way out", async () => {
    const id = await makeDoc();
    const none = await callTool(owner, "update_send_settings", { document_id: id });
    expect(text(none)).toContain("reminder_cadence_days");
    expect(text(none)).toContain(FIX_ARG);
    expect(text(await callTool(owner, "update_send_settings", { document_id: id, reminder_cap: 0 }))).toContain(
      "1 or more",
    );
    expect(text(await callTool(owner, "update_send_settings", { document_id: id, ordering: "random" }))).toContain(
      '"parallel" or "sequential"',
    );
    const notSigner = await callTool(owner, "update_send_settings", { document_id: id, signer_order: ["rcp_nope"] });
    expect(text(notSigner)).toContain("not a signer on this document");
    expect(text(notSigner)).toContain(DEAD_END);

    const { id: sent } = await pendingDoc();
    const frozen = await callTool(owner, "update_send_settings", { document_id: sent, reminder_cap: 2 });
    expect(text(frozen)).toContain("draft-only");
    expect(text(frozen)).toContain("void_document");
  });
});

describe("update_field", () => {
  it("moves and relabels a field in place; refuses a stranger and an off-page box", async () => {
    const id = await makeDoc();
    const r = await addRecipient(db, id, { name: "Cy", email: `cy-${id}@test.local`, role: "signer" });
    const cc = await addRecipient(db, id, { name: "Di", email: `di-${id}@test.local`, role: "cc" });
    const f = await addField(db, id, { recipientId: r.id, type: "text", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05 });

    expect(text(await callTool(stranger, "update_field", { field_id: f.id, x: 0.3 }))).toContain("Field not found");

    const moved = json<{ field: { id: string; x: number; label: string | null } }>(
      await callTool(owner, "update_field", { field_id: f.id, x: 0.5, label: "Company" }),
    );
    expect(moved.field).toMatchObject({ id: f.id, x: 0.5, label: "Company" });
    const cleared = json<{ field: { label: string | null } }>(
      await callTool(owner, "update_field", { field_id: f.id, label: null }),
    );
    expect(cleared.field.label).toBeNull();

    const off = await callTool(owner, "update_field", { field_id: f.id, x: 0.95 });
    expect(off.isError).toBe(true);
    expect(text(off)).toContain("out of page bounds");
    expect(text(off)).toContain("get_document");
    const toCc = await callTool(owner, "update_field", { field_id: f.id, recipient_id: cc.id });
    expect(text(toCc)).toContain("signer recipients");

    expect(text(await callTool(owner, "update_field", { field_id: f.id }))).toContain("Pass at least one change");
    expect(text(await callTool(owner, "update_field", { field_id: f.id, type: "stamp" }))).toContain("type must be one of");
  });
});

describe("detect_fields", () => {
  it("needs a signer, then places tagged fields once (a repeat adds nothing)", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([595, 842]);
    page.drawText("{{Signature;type=signature}}", { x: 50, y: 700, size: 10, font });
    const id = await makeDoc({ pdf: Buffer.from(await pdf.save()) });

    expect(text(await callTool(stranger, "detect_fields", { document_id: id }))).toContain("not found");
    const noSigner = await callTool(owner, "detect_fields", { document_id: id });
    expect(noSigner.isError).toBe(true);
    expect(text(noSigner)).toContain("add_recipient");

    const r = await addRecipient(db, id, { name: "Ed", email: `ed-${id}@test.local`, role: "signer" });
    const res = json<{ addedCount: number; added: { recipientId: string; type: string }[]; next: string }>(
      await callTool(owner, "detect_fields", { document_id: id }),
    );
    expect(res.addedCount).toBeGreaterThanOrEqual(1);
    expect(res.added[0]).toMatchObject({ recipientId: r.id, type: "signature" });
    expect(res.next).toContain("get_document");

    const again = json<{ addedCount: number; duplicates: number }>(
      await callTool(owner, "detect_fields", { document_id: id }),
    );
    expect(again.addedCount).toBe(0);
    expect(again.duplicates).toBeGreaterThanOrEqual(1);
  });
});

describe("the refusal grammar on existing tools", () => {
  it("managers only, not-found and lifecycle refusals all name a next step and say retrying will not help", async () => {
    const denied = await callTool(owner, "list_users", {});
    expect(text(denied)).toContain("managers only");
    expect(text(denied)).toContain(DEAD_END);

    const missing = await callTool(owner, "get_document", { document_id: "doc_missing" });
    expect(text(missing)).toContain("search_documents");
    expect(text(missing)).toContain(DEAD_END);

    const { id } = await pendingDoc();
    const del = await callTool(owner, "delete_document", { document_id: id });
    expect(text(del)).toContain("void_document");
    expect(text(del)).toContain(DEAD_END);
  });

  it("the manager lists page with total and a nextOffset absent on the last page", async () => {
    const one = json<{ total: number; nextOffset?: number; users: unknown[] }>(
      await callTool(admin, "list_users", { limit: 1 }),
    );
    expect(one.users).toHaveLength(1);
    expect(one.total).toBeGreaterThanOrEqual(3);
    expect(one.nextOffset).toBe(1);
    const tail = json<{ nextOffset?: number; users: unknown[] }>(
      await callTool(admin, "list_users", { offset: one.total - 1 }),
    );
    expect(tail.users).toHaveLength(1);
    expect(tail.nextOffset).toBeUndefined();
    expect(text(await callTool(admin, "list_webhooks", { limit: "10" }))).toContain("must be a whole number");
  });

  it("create_document sets a sequential order in the creating insert", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]);
    const res = json<{ id: string; ordering: string }>(
      await callTool(owner, "create_document", {
        title: "R2 sequential",
        pdf_base64: Buffer.from(await pdf.save()).toString("base64"),
        ordering: "sequential",
      }),
    );
    expect(res.ordering).toBe("sequential");
    expect((await getDocument(db, res.id))!.ordering).toBe("sequential");
  });
});

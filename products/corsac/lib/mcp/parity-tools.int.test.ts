import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, inArray } from "drizzle-orm";
import { createApiKey, verifyBearer, type ApiKeyRow } from "@/lib/api/keys";
import { db } from "@/lib/db/client";
import { apiKeys, bulkBatches, contacts, instanceSettings, jobOutbox, notifications, userInvites, users, webhooks } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument, getDocument, sendDocument } from "@/lib/documents/service";
import { newId } from "@/lib/ids";
import { createWebhook } from "@/lib/webhooks/service";
import { callTool } from "./tools";

/**
 * The parity tools against a scratch database: for each, the screen's guard as an MCP identity
 * carries it (a stranger or a member reads as not found or is refused), the happy path through the same service the
 * screen calls, and the refusal naming the next step.
 */

let owner: ApiKeyRow;
let stranger: ApiKeyRow;
let admin: ApiKeyRow;
const created: string[] = [];

async function makeUser(role: "admin" | "member") {
  const id = newId("usr");
  await db.insert(users).values({ id, email: `par-${id}@test.local`, name: `Parity ${role}`, role, passwordHash: "x" });
  created.push(id);
  const { key } = await createApiKey(db, { label: `par-${role}`, createdBy: id });
  const verified = await verifyBearer(db, key);
  if (!verified.ok) throw new Error("fresh key did not verify");
  return verified.row;
}

async function pdfBytes(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  return Buffer.from(await pdf.save());
}

async function makeDoc(opts: { kind?: "document" | "template"; by?: ApiKeyRow } = {}) {
  const { id } = await createDocument(db, {
    ownerId: (opts.by ?? owner).createdBy,
    title: "Parity doc",
    kind: opts.kind,
    pdf: { bytes: await pdfBytes(), filename: "p.pdf" },
  });
  return id;
}

const text = (r: { content: { text?: string }[] }) => r.content.map((c) => c.text ?? "").join("\n");
const json = <T = Record<string, unknown>>(r: { content: { text?: string }[] }) => JSON.parse(r.content[0]!.text!) as T;
const FIX_ARG = "Nothing was changed: correct the argument and call again.";
const DEAD_END = "Calling again without changing anything will not help.";
const MANAGERS_ONLY = "managers only";

beforeAll(async () => {
  owner = await makeUser("member");
  stranger = await makeUser("member");
  admin = await makeUser("admin");
});

afterAll(async () => {
  await db.delete(notifications).where(inArray(notifications.userId, created));
  await db.delete(contacts).where(inArray(contacts.ownerId, created));
  await db.delete(webhooks).where(inArray(webhooks.createdBy, created));
  await db.delete(userInvites).where(inArray(userInvites.invitedBy, created));
  await db.delete(apiKeys).where(inArray(apiKeys.createdBy, created));
  await db.update(bulkBatches).set({ createdBy: null }).where(inArray(bulkBatches.createdBy, created));
  await db.update(users).set({ role: "member" }).where(inArray(users.id, created));
  const { documents } = await import("@/lib/db/schema");
  await db.update(documents).set({ ownerId: null, archivedBy: null }).where(inArray(documents.ownerId, created));
  await db.delete(users).where(inArray(users.id, created));
});

describe("archive_document, restore_document, list_archived", () => {
  it("puts a draft away and back; a stranger reads it as missing; pending is refused", async () => {
    const id = await makeDoc();
    const theirs = await callTool(stranger, "archive_document", { document_id: id });
    expect(text(theirs)).toContain("not found");

    const res = await callTool(owner, "archive_document", { document_id: id });
    expect(res.isError).toBeFalsy();
    expect(json(res)).toMatchObject({ id, archived: true });
    const listed = json<{ archived: { id: string }[] }>(await callTool(owner, "list_archived", {}));
    expect(listed.archived.map((d) => d.id)).toContain(id);
    const search = json<{ documents: { id: string }[] }>(await callTool(owner, "search_documents", {}));
    expect(search.documents.map((d) => d.id)).not.toContain(id);

    expect(json(await callTool(owner, "restore_document", { document_id: id }))).toMatchObject({ archived: false });
    expect((await getDocument(db, id))!.archivedAt).toBeNull();

    const pending = await makeDoc();
    const signer = await addRecipient(db, pending, { name: "Ada", email: `ada-${pending}@test.local`, role: "signer" });
    await addField(db, pending, { recipientId: signer.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05, required: true });
    await sendDocument(db, pending);
    const refused = await callTool(owner, "archive_document", { document_id: pending });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("void_document");
  });
});

describe("set_document_visibility, share_document, unshare_document", () => {
  it("lets the owner change the level and the share list, which get_document then reports", async () => {
    const id = await makeDoc();
    const notMine = await callTool(stranger, "set_document_visibility", { document_id: id, visibility: "org" });
    expect(notMine.isError).toBe(true);
    expect(text(notMine)).toContain("Only a document's owner");
    expect(text(await callTool(owner, "set_document_visibility", { document_id: id, visibility: "nobody" }))).toContain(FIX_ARG);

    expect(json(await callTool(owner, "set_document_visibility", { document_id: id, visibility: "private" }))).toMatchObject({
      visibility: "private",
    });
    expect(text(await callTool(owner, "share_document", { document_id: id, email: "not-an-address" }))).toContain(FIX_ARG);
    const shared = json<{ sharedWith: string[] }>(
      await callTool(owner, "share_document", { document_id: id, email: "reader@test.local" }),
    );
    expect(shared.sharedWith).toEqual(["reader@test.local"]);
    const detail = json<{ visibility: string; sharing: { sharedWith: string[]; viewLink: unknown } }>(
      await callTool(owner, "get_document", { document_id: id }),
    );
    expect(detail.visibility).toBe("private");
    expect(detail.sharing).toEqual({ sharedWith: ["reader@test.local"], viewLink: null });

    const after = json<{ sharedWith: string[] }>(
      await callTool(owner, "unshare_document", { document_id: id, email: "READER@test.local" }),
    );
    expect(after.sharedWith).toEqual([]);
    // A private document is out of a stranger's reach, so sharing it is too.
    expect(text(await callTool(stranger, "share_document", { document_id: id, email: "x@test.local" }))).toContain("not found");
  });
});

describe("list_contacts and forget_contact", () => {
  it("reads and prunes only the caller's own address book", async () => {
    const id = newId("cnt");
    await db.insert(contacts).values({ id, ownerId: owner.createdBy, name: "Grace", email: "grace@test.local" });
    const mine = json<{ contacts: { id: string }[] }>(await callTool(owner, "list_contacts", {}));
    expect(mine.contacts.map((c) => c.id)).toContain(id);
    const theirs = json<{ contacts: { id: string }[] }>(await callTool(stranger, "list_contacts", {}));
    expect(theirs.contacts.map((c) => c.id)).not.toContain(id);

    await callTool(stranger, "forget_contact", { contact_id: id, confirm: id });
    expect(await db.select().from(contacts).where(eq(contacts.id, id))).toHaveLength(1);
    expect(json(await callTool(owner, "forget_contact", { contact_id: id, confirm: id }))).toMatchObject({ forgotten: true });
    expect(await db.select().from(contacts).where(eq(contacts.id, id))).toHaveLength(0);
  });
});

describe("redetect_fields and suggest_invite", () => {
  it("re-runs detection on an owned draft and answers plainly when no suggestion service is configured", async () => {
    const id = await makeDoc();
    await addRecipient(db, id, { name: "Ada", email: `ada-${id}@test.local`, role: "signer" });
    expect(text(await callTool(stranger, "redetect_fields", { document_id: id, confirm: id }))).toContain("not found");
    const res = await callTool(owner, "redetect_fields", { document_id: id, confirm: id });
    expect(res.isError).toBeFalsy();
    expect(json(res)).toMatchObject({ documentId: id, addedCount: expect.any(Number) });

    const suggestion = await callTool(owner, "suggest_invite", { document_id: id });
    expect(suggestion.isError).toBeFalsy();
    expect(json(suggestion)).toMatchObject({ documentId: id, configured: false });
  });
});

describe("preview_bulk_send, get_bulk_batch, update_template", () => {
  it("checks a CSV into bulk_send_template's rows, then reads the batch it starts", async () => {
    const tpl = await makeDoc({ kind: "template" });
    await addRecipient(db, tpl, { name: "Client", email: "client@placeholder.local", role: "signer", roleName: "Client" });

    const bad = json<{ ok: boolean; fileErrors: string[] }>(
      await callTool(owner, "preview_bulk_send", { template_id: tpl, csv: "Title,Wrong\nx,y\n" }),
    );
    expect(bad.ok).toBe(false);
    expect(bad.fileErrors.join(" ")).toContain("Client name");

    const csv = "Title,Client name,Client email\nFirst,Ada,ada-bulk@test.local\n";
    const preview = json<{ ok: boolean; rows: unknown[] }>(
      await callTool(owner, "preview_bulk_send", { template_id: tpl, csv_base64: Buffer.from(csv).toString("base64") }),
    );
    expect(preview.ok).toBe(true);
    expect(preview.rows).toEqual([{ title: "First", roles: [{ role: "Client", name: "Ada", email: "ada-bulk@test.local" }] }]);

    const sent = json<{ batchId: string }>(
      await callTool(owner, "bulk_send_template", { template_id: tpl, rows: preview.rows, confirm: tpl }),
    );
    const batch = await callTool(owner, "get_bulk_batch", { batch_id: sent.batchId });
    expect(json(batch)).toMatchObject({ id: sent.batchId, templateId: tpl, total: 1 });
    expect(text(await callTool(stranger, "get_bulk_batch", { batch_id: sent.batchId }))).toContain("not found");
    expect(json(await callTool(admin, "get_bulk_batch", { batch_id: sent.batchId }))).toMatchObject({ total: 1 });

    expect(text(await callTool(owner, "update_template", { template_id: tpl }))).toContain(FIX_ARG);
    expect(text(await callTool(stranger, "update_template", { template_id: tpl, title: "x" }))).toContain("not found");
    expect(json(await callTool(owner, "update_template", { template_id: tpl, title: "Renamed", test_mode: true }))).toMatchObject({
      title: "Renamed",
      testMode: true,
    });
  });
});

describe("search_documents filters and download_document certificate", () => {
  it("narrows by sharing level, refuses owner_id to a member, and has no certificate before the seal", async () => {
    const id = await makeDoc();
    await callTool(owner, "set_document_visibility", { document_id: id, visibility: "org" });
    const org = json<{ documents: { id: string }[] }>(await callTool(owner, "search_documents", { visibility: "org" }));
    expect(org.documents.map((d) => d.id)).toContain(id);
    const priv = json<{ documents: { id: string }[] }>(await callTool(owner, "search_documents", { visibility: "private" }));
    expect(priv.documents.map((d) => d.id)).not.toContain(id);
    expect(text(await callTool(owner, "search_documents", { owner_id: admin.createdBy }))).toContain(FIX_ARG);
    const byOwner = json<{ documents: { id: string }[] }>(
      await callTool(admin, "search_documents", { owner_id: owner.createdBy }),
    );
    expect(byOwner.documents.map((d) => d.id)).toContain(id);

    const cert = await callTool(owner, "download_document", { document_id: id, file: "certificate" });
    expect(cert.isError).toBe(true);
    expect(text(cert)).toContain("not sealed yet");
  });
});

describe("verify_pdf", () => {
  it("says a PDF this instance never saw is unknown", async () => {
    const res = await callTool(owner, "verify_pdf", { pdf_base64: (await pdfBytes()).toString("base64") });
    expect(json(res)).toMatchObject({ kind: "unknown" });
  });
});

describe("the Settings tools", () => {
  it("are managers only", async () => {
    for (const name of [
      "invite_user",
      "set_user_role",
      "create_webhook",
      "get_webhook",
      "list_jobs",
      "retry_job",
      "get_settings",
      "update_settings",
      "get_company_settings",
      "update_branding",
      "get_update_status",
    ]) {
      const res = await callTool(owner, name, {});
      expect(res.isError, name).toBe(true);
      expect(text(res), name).toContain(MANAGERS_ONLY);
    }
  });

  it("refuse an invitation while mail is off (its link would be a credential), and change a level", async () => {
    const email = `invitee-${newId("usr")}@test.local`;
    // The test environment has no mail backend: the link would be the only way in, and no tool returns one.
    const invited = await callTool(admin, "invite_user", { email, role: "member" });
    expect(invited.isError).toBe(true);
    expect(text(invited)).toContain("Settings, People");
    expect(text(invited)).not.toContain("/invite/");
    expect(await db.select().from(userInvites).where(eq(userInvites.email, email))).toHaveLength(0);

    expect(json(await callTool(admin, "set_user_role", { user_id: stranger.createdBy, role: "admin" }))).toMatchObject({ role: "admin" });
    expect(json(await callTool(admin, "set_user_role", { user_id: stranger.createdBy, role: "member" }))).toMatchObject({ role: "member" });
    expect(text(await callTool(admin, "set_user_role", { user_id: stranger.createdBy, role: "owner" }))).toContain(FIX_ARG);
  });

  it("refuse a private webhook address, and read one without its secret", async () => {
    const refused = await callTool(admin, "create_webhook", { url: "https://127.0.0.1/hook", events: ["document.completed"] });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain(FIX_ARG);
    expect(text(await callTool(admin, "create_webhook", { url: "https://example.com", events: ["nope"] }))).toContain(FIX_ARG);

    const { id } = await createWebhook(
      db,
      { url: "https://hooks.example.com/corsac", events: ["document.completed"], createdBy: admin.createdBy },
      async () => [{ address: "93.184.216.34", family: 4 }],
    );
    const res = await callTool(admin, "get_webhook", { webhook_id: id });
    expect(json(res)).toMatchObject({ id, deliveries: [] });
    expect(text(res)).not.toContain("whsec_");
    expect(text(await callTool(admin, "get_webhook", { webhook_id: "wbh_missing" }))).toContain("list_webhooks");
  });

  it("list jobs and retry only a dead one", async () => {
    const id = newId("job");
    await db.insert(jobOutbox).values({ id, kind: "email.send", payload: { to: "x@test.local" }, status: "dead", attempts: 5, maxAttempts: 5 });
    try {
      const jobs = json<{ jobs: { id: string; retryable: boolean }[] }>(await callTool(admin, "list_jobs", { status: "dead" }));
      expect(jobs.jobs.find((j) => j.id === id)).toMatchObject({ retryable: true });
      expect(json(await callTool(admin, "retry_job", { job_id: id }))).toMatchObject({ status: "pending" });
      const again = await callTool(admin, "retry_job", { job_id: id });
      expect(text(again)).toContain(DEAD_END);
    } finally {
      await db.delete(jobOutbox).where(eq(jobOutbox.id, id));
    }
  });

  it("read and change the settings, all or nothing", async () => {
    const before = json<{ reminderCap: number; sealCertificates: unknown[] }>(await callTool(admin, "get_settings", {}));
    expect(Array.isArray(before.sealCertificates)).toBe(true);
    try {
      const saved = json<{ reminderCap: number; defaultSharing: string }>(
        await callTool(admin, "update_settings", { reminder_cap: before.reminderCap + 1, default_sharing: "org" }),
      );
      expect(saved).toMatchObject({ reminderCap: before.reminderCap + 1, defaultSharing: "org" });
      const refused = await callTool(admin, "update_settings", { reminder_cap: 99, retention_years: 500 });
      expect(text(refused)).toContain(FIX_ARG);
      expect(json<{ reminderCap: number }>(await callTool(admin, "get_settings", {})).reminderCap).toBe(before.reminderCap + 1);
      const sharing = json<{ defaultSharing: string; levels: unknown[] }>(await callTool(owner, "get_sharing_settings", {}));
      expect(sharing.defaultSharing).toBe("org");
      expect(sharing.levels).toHaveLength(3);
      expect(text(await callTool(admin, "update_settings", { embed_origins: ["https://*.example.com"] }))).toContain(FIX_ARG);
    } finally {
      await callTool(admin, "update_settings", { reminder_cap: before.reminderCap, default_sharing: "admins" });
    }
  });

  it("read and change the branding, keeping what was not passed", async () => {
    const [row] = await db.select().from(instanceSettings).where(eq(instanceSettings.id, "default"));
    try {
      await callTool(admin, "update_branding", { name: "Parity Co", footer: "One line" });
      const company = json<{ branding: { name: string; footer: string } }>(await callTool(admin, "get_company_settings", {}));
      expect(company.branding).toMatchObject({ name: "Parity Co", footer: "One line" });
      await callTool(admin, "update_branding", { footer: null });
      const after = json<{ branding: { name: string; footer: string | null } }>(await callTool(admin, "get_company_settings", {}));
      expect(after.branding).toMatchObject({ name: "Parity Co", footer: null });
      expect(text(await callTool(admin, "update_branding", { accent: "not-a-colour" }))).toContain(FIX_ARG);
    } finally {
      await db
        .update(instanceSettings)
        .set({ brandName: row?.brandName ?? null, brandFooter: row?.brandFooter ?? null })
        .where(eq(instanceSettings.id, "default"));
    }
  });
});

describe("the bell, the account and bug reports", () => {
  it("lists, marks and clears only the caller's notifications, and changes their settings", async () => {
    const ids = [newId("ntf"), newId("ntf")];
    await db.insert(notifications).values(ids.map((id) => ({ id, userId: owner.createdBy, event: "recipient.signed", documentTitle: "Parity" })));
    const feed = json<{ unread: number; notifications: { id: string }[] }>(await callTool(owner, "list_notifications", {}));
    expect(feed.unread).toBe(2);
    expect(json<{ notifications: unknown[] }>(await callTool(stranger, "list_notifications", {})).notifications).toHaveLength(0);

    expect(json(await callTool(owner, "mark_notifications_read", { ids: [ids[0]] }))).toMatchObject({ marked: 1, unread: 1 });
    expect(text(await callTool(owner, "clear_notifications", { scope: "listed", confirm: "listed" }))).toContain(FIX_ARG);
    expect(json(await callTool(owner, "clear_notifications", { scope: "listed", ids: [ids[0]], confirm: "listed" }))).toMatchObject({ cleared: 1 });
    expect(json(await callTool(owner, "clear_notifications", { scope: "all", confirm: "all" }))).toMatchObject({ cleared: 1 });

    const prefs = json<{ topics: { id: string }[] }>(await callTool(owner, "get_notification_preferences", {}));
    expect(prefs.topics.map((t) => t.id)).toEqual(["signed", "declined", "completed", "expired"]);
    expect(text(await callTool(owner, "update_notification_preferences", { inbox: { nonsense: true } }))).toContain(FIX_ARG);
    const next = json<{ topics: { id: string; inbox?: boolean }[] }>(
      await callTool(owner, "update_notification_preferences", { inbox: { signed: false } }),
    );
    expect(next.topics.find((t) => t.id === "signed")?.inbox).toBe(false);
  });

  it("says who the caller is, and that bug reports are not wired here", async () => {
    expect(json(await callTool(owner, "get_me", {}))).toMatchObject({ id: owner.createdBy, role: "member", kind: "person" });
    const bug = await callTool(owner, "report_bug", { kind: "bug", severity: "low", description: "Something odd happened here." });
    expect(bug.isError).toBe(true);
    expect(text(bug)).toContain("not configured");
  });
});

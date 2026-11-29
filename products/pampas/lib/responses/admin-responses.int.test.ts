import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { acceptResponseAction, restoreResponseAction } from "@/app/(admin)/forms/actions";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { createSession } from "@/lib/auth/session";
import { db, sql } from "@/lib/db/client";
import { auditEvents, destinations, users } from "@/lib/db/schema";
import { clearSentMailbox, sentMailbox } from "@/lib/email/transport";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { requestOtp, verifyOtp } from "@/lib/recipients/otp";
import { addRecipients, listRecipients } from "@/lib/recipients/service";
import { loadRespondentSession } from "@/lib/recipients/session";
import { deriveRecipientToken } from "@/lib/recipients/tokens";
import { createDraft, createRecipientDraft, loadRecipientByToken } from "@/lib/responses/drafts";
import { getResponseDetail, listResponses } from "@/lib/responses/admin";
import { submitDraft } from "@/lib/responses/submit";
import { rightsDelete, rightsEdit } from "@/lib/responses/rights";
import { deriveRightsToken } from "@/lib/responses/tokens";
import { putObject } from "@/lib/storage";
import { resetDb } from "@/lib/test/db";
import contact from "../../templates/contact.json";

const activeCookie = vi.hoisted(() => ({ value: null as string | null }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const cookie = activeCookie.value
        ?.split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${name}=`));
      return cookie ? { name, value: cookie.slice(name.length + 1) } : undefined;
    },
  }),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const USER_ID = "usr_responses_admin";
const good = { name: "Ada", email: "ada@example.com", reason: "build", message: "hi" };

async function published(key = "contact"): Promise<string> {
  const { formId } = await importDefinition(contact, { key, name: `Contact ${key}`, dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  return formId;
}

/** Submit a response on the form; `hp` set flags it as honeypot spam. */
async function submitted(key: string, hp?: string): Promise<string> {
  const d = await createDraft({ formKey: key, hidden: {}, utm: {} });
  if ("error" in d) throw new Error(d.error);
  await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`;
  const r = await submitDraft(d.resumeToken, { answers: good, hp }, { nowDate: "2026-08-20" });
  if (!r.ok) throw new Error(r.code);
  return r.responseId;
}

/** The 6-digit code from the newest suppressed email. */
function lastCode(): string {
  const m = /\b(\d{6})\b/.exec(sentMailbox[sentMailbox.length - 1].text);
  if (!m) throw new Error("no 6-digit code in the last email");
  return m[1];
}

/** An addressed submit through a recipient link — OTP recipients verify first (§9). */
async function submittedVia(recipientId: string): Promise<string> {
  const loaded = await loadRecipientByToken(deriveRecipientToken(recipientId));
  if (!loaded) throw new Error("recipient not found");
  let session = null;
  if (loaded.recipient.authMode === "otp") {
    const req = await requestOtp(recipientId);
    if (!req.ok) throw new Error("otp request failed");
    const v = await verifyOtp(recipientId, lastCode());
    if (!v.ok) throw new Error(v.code);
    session = await loadRespondentSession(v.session);
  }
  const d = await createRecipientDraft(loaded.recipient, loaded.form, { hidden: {}, utm: {} });
  if ("error" in d) throw new Error(d.error);
  await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`;
  const r = await submitDraft(d.resumeToken, { answers: good }, { nowDate: "2026-08-20" }, session);
  if (!r.ok) throw new Error(r.code);
  return r.responseId;
}

async function signIn(): Promise<void> {
  await db.insert(users).values({
    id: USER_ID,
    email: "responses-admin@example.test",
    name: "Responses Admin",
    passwordHash: "not-used-in-this-test",
    role: "admin",
  });
  const { token } = await createSession(db, USER_ID, { ip: "192.0.2.41", userAgent: "pampas-responses-test" });
  activeCookie.value = `${SESSION_COOKIE}=${token}`;
}

describe("admin responses", () => {
  beforeEach(async () => {
    await resetDb();
    activeCookie.value = null;
    clearSentMailbox();
  });

  it("lists only submitted responses, newest first, with version/spam/email fields", async () => {
    const formId = await published();
    const older = await submitted("contact");
    await sql`UPDATE responses SET submitted_at = submitted_at - interval '1 hour' WHERE id = ${older}`;
    const newer = await submitted("contact");
    // an open draft must never appear
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);

    const rows = await listResponses(formId, { filter: "all" });
    expect(rows.map((r) => r.id)).toEqual([newer, older]);
    expect(rows[0]).toMatchObject({
      status: "submitted",
      testMode: false,
      suspectedSpam: false,
      spamReasons: [],
      versionNumber: 1,
      verifiedEmail: null,
    });
    expect(rows[0].submittedAt).toBeInstanceOf(Date);
  });

  it('filter: "spam" returns only flagged rows', async () => {
    const formId = await published();
    await submitted("contact");
    const flagged = await submitted("contact", "gotcha");

    expect((await listResponses(formId, { filter: "all" })).map((r) => r.id).sort()).toHaveLength(2);
    const spam = await listResponses(formId, { filter: "spam" });
    expect(spam.map((r) => r.id)).toEqual([flagged]);
    expect(spam[0].spamReasons).toEqual(["honeypot"]);
  });

  it("getResponseDetail refuses a response that belongs to another form (leak guard)", async () => {
    const formA = await published("contact");
    const formB = await published("other");
    const responseB = await submitted("other");

    expect(await getResponseDetail(formA, responseB)).toBeNull();

    const detail = await getResponseDetail(formB, responseB);
    expect(detail).not.toBeNull();
    if (!detail) return;
    expect(detail.response).toMatchObject({ id: responseB, versionNumber: 1, suspectedSpam: false });
    // labels + pages come from the pinned version's definition; text via answerText
    expect(detail.answers).toEqual([
      { fieldKey: "name", label: "Your name", pageId: "p1", text: "Ada" },
      { fieldKey: "email", label: "Email", pageId: "p1", text: "ada@example.com" },
      { fieldKey: "reason", label: "What is this about?", pageId: "p1", text: "We need software that doesn't exist yet (BUILD)" },
      { fieldKey: "message", label: "Tell us a little", pageId: "p1", text: "hi" },
    ]);
    expect(detail.definition.pages[0]).toMatchObject({ id: "p1", title: "Get in touch" });
  });

  it("accept flips the flag, fires the withheld deliveries once, and audits the count", async () => {
    const formId = await published();
    await db.insert(destinations).values({ id: "dst_enabled", formId, type: "email_notify", config: { type: "email_notify", to: ["ops@example.com"] }, enabled: true });
    await db.insert(destinations).values({ id: "dst_disabled", formId, type: "email_notify", config: { type: "email_notify", to: ["ops@example.com"] }, enabled: false });
    const responseId = await submitted("contact", "gotcha");
    expect(await sql`SELECT id FROM deliveries`).toHaveLength(0);
    await signIn();

    // wrong form id in the conditional UPDATE → no row, nothing fires
    expect(await acceptResponseAction("frm_other", responseId)).toEqual({ error: "not_flagged" });
    expect(await sql`SELECT id FROM deliveries`).toHaveLength(0);

    expect(await acceptResponseAction(formId, responseId)).toEqual({});
    const [row] = await sql`SELECT suspected_spam, spam_reasons FROM responses WHERE id = ${responseId}`;
    expect(row).toEqual({ suspected_spam: false, spam_reasons: ["honeypot"] }); // reasons kept as history
    const deliveryRows = await sql`SELECT destination_id FROM deliveries`;
    expect(deliveryRows).toHaveLength(1);
    expect(deliveryRows[0].destination_id).toBe("dst_enabled");
    expect(await sql`SELECT id FROM job_outbox WHERE kind = 'delivery.run'`).toHaveLength(1);

    const audits = await db.select().from(auditEvents).where(eq(auditEvents.action, "response.spam_accept"));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorType: "user", actorId: USER_ID, targetType: "response", targetId: responseId, meta: { deliveries: 1 } });
    expect(Object.keys(audits[0].meta)).toEqual(["deliveries"]);

    // double-click guard: second accept is a no-op with no duplicate deliveries
    expect(await acceptResponseAction(formId, responseId)).toEqual({ error: "not_flagged" });
    expect(await sql`SELECT id FROM deliveries`).toHaveLength(1);
    expect(await sql`SELECT id FROM job_outbox WHERE kind = 'delivery.run'`).toHaveLength(1);
    expect(await db.select().from(auditEvents).where(eq(auditEvents.action, "response.spam_accept"))).toHaveLength(1);
  });

  it("getResponseDetail answers carry files: a 1-hour signed url for servable, url null for expired, no storageKey anywhere", async () => {
    const filesDef = {
      schemaVersion: 1,
      pages: [{ id: "p1" }],
      fields: [
        { id: "att", key: "att", type: "file_upload", label: "Attachments", pageId: "p1", validation: {} },
        { id: "note", key: "note", type: "short_text", label: "Note", pageId: "p1", validation: {} },
      ],
      screens: { thankYou: { title: "Thanks" } },
    };
    const { formId } = await importDefinition(filesDef as never, { key: "afile", name: "Admin Files", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const d = await createDraft({ formKey: "afile", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`;
    const ids = ["fil_admgood0000000", "fil_admold00000000"];
    const keys: string[] = [];
    for (const id of ids) {
      const key = `files/${d.responseId}/${id}`;
      keys.push(key);
      await sql`INSERT INTO files (id, response_id, field_id, storage_key, name, size, declared_mime)
                VALUES (${id}, ${d.responseId}, 'att', ${key}, 'a.txt', 3, 'text/plain')`;
      await putObject(key, Buffer.from("abc"));
    }
    const r = await submitDraft(d.resumeToken, { answers: { att: ids, note: "hi" } } as never, { nowDate: "2026-08-20" });
    if (!r.ok) throw new Error(r.code);
    await sql`UPDATE files SET retention_at = now() - interval '1 day' WHERE id = ${ids[1]}`;

    const detail = await getResponseDetail(formId, d.responseId);
    expect(detail).not.toBeNull();
    if (!detail) return;
    const att = detail.answers.find((a) => a.fieldKey === "att");
    expect(att?.files).toHaveLength(2);
    const good = att!.files!.find((f) => f.fileId === ids[0])!;
    expect(good).toMatchObject({ name: "a.txt", size: 3, expired: false });
    expect(good.url).toMatch(new RegExp(`^/api/public/files/${ids[0]}\\?exp=\\d+&sig=`));
    const hoursOut = (Number(new URL(good.url!, "http://x").searchParams.get("exp")) - Date.now()) / 3_600_000;
    expect(hoursOut).toBeGreaterThan(0.9);
    expect(hoursOut).toBeLessThan(1.1);
    expect(att!.files!.find((f) => f.fileId === ids[1])).toMatchObject({ expired: true, url: null });
    expect(detail.answers.find((a) => a.fieldKey === "note")?.files).toBeUndefined();
    const serialized = JSON.stringify(detail);
    expect(serialized).not.toContain("storageKey");
    for (const key of keys) expect(serialized).not.toContain(key);
  });

  it('filter: "deleted" returns only tombstoned rows; "all" and "spam" never do', async () => {
    const formId = await published();
    const live = await submitted("contact");
    const gone = await submitted("contact");
    await sql`UPDATE responses SET deleted_at = now() WHERE id = ${gone}`;

    expect((await listResponses(formId, { filter: "all" })).map((r) => r.id)).toEqual([live]);
    const deleted = await listResponses(formId, { filter: "deleted" });
    expect(deleted.map((r) => r.id)).toEqual([gone]);
    expect(deleted[0].deletedAt).toBeInstanceOf(Date);
    expect((await listResponses(formId, { filter: "spam" })).map((r) => r.id)).toEqual([]);

    const detail = await getResponseDetail(formId, gone);
    expect(detail?.response.deletedAt).toBeInstanceOf(Date);
  });

  it("restore clears deletedAt within the grace window, audits ids-only, and leaves cancelled deliveries cancelled", async () => {
    const formId = await published();
    await db.insert(destinations).values({ id: "dst_restore", formId, type: "email_notify", config: { type: "email_notify", to: ["ops@example.com"] }, enabled: true });
    const responseId = await submitted("contact");
    expect(await sql`SELECT id FROM deliveries WHERE status = 'pending'`).toHaveLength(1);

    // the respondent tombstones — pending deliveries cancel (rights.int covers the rest)
    const del = await rightsDelete(deriveRightsToken(responseId), new Request("https://x"));
    expect(del.ok).toBe(true);
    await signIn();

    // wrong form id: conditional UPDATE matches nothing
    expect(await restoreResponseAction("frm_other", responseId)).toEqual({ error: "not_restorable" });

    expect(await restoreResponseAction(formId, responseId)).toEqual({});
    const [row] = await sql`SELECT deleted_at FROM responses WHERE id = ${responseId}`;
    expect(row.deleted_at).toBeNull();
    // cancelled deliveries stay cancelled — restore never re-fires them
    expect((await sql`SELECT status FROM deliveries`).map((r) => r.status)).toEqual(["cancelled"]);
    const audits = await db.select().from(auditEvents).where(eq(auditEvents.action, "response.restore"));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorType: "user", actorId: USER_ID, targetType: "response", targetId: responseId, meta: { formId } });
    expect(Object.keys(audits[0].meta)).toEqual(["formId"]);

    // double-restore: nothing to clear
    expect(await restoreResponseAction(formId, responseId)).toEqual({ error: "not_restorable" });
    expect(await db.select().from(auditEvents).where(eq(auditEvents.action, "response.restore"))).toHaveLength(1);
  });

  it("restore refuses a tombstone past the 30-day grace window", async () => {
    const formId = await published();
    const responseId = await submitted("contact");
    await sql`UPDATE responses SET deleted_at = now() - interval '31 days' WHERE id = ${responseId}`;
    await signIn();

    expect(await restoreResponseAction(formId, responseId)).toEqual({ error: "not_restorable" });
    const [row] = await sql`SELECT deleted_at FROM responses WHERE id = ${responseId}`;
    expect(row.deleted_at).not.toBeNull();
    expect(await db.select().from(auditEvents).where(eq(auditEvents.action, "response.restore"))).toHaveLength(0);
  });

  it("verified/recipient filters partition the list; rows and detail name the recipient (purged vs gone)", async () => {
    const formId = await published();
    const anon = await submitted("contact");
    await addRecipients(formId, { type: "user", id: USER_ID }, [{ email: "vera@client.com" }], { authMode: "otp", singleUse: false });
    await addRecipients(formId, { type: "user", id: USER_ID }, [{ email: "lena@client.com" }], { authMode: "link", singleUse: false });
    const byEmail = new Map((await listRecipients(formId)).map((r) => [r.email, r]));
    const vera = byEmail.get("vera@client.com")!;
    const lena = byEmail.get("lena@client.com")!;
    const verified = await submittedVia(vera.id);
    const addressed = await submittedVia(lena.id);

    const all = new Map((await listResponses(formId, { filter: "all" })).map((r) => [r.id, r]));
    expect(all.size).toBe(3);
    expect(all.get(anon)!.recipientEmail).toBeNull();
    expect(all.get(verified)!).toMatchObject({ recipientEmail: "vera@client.com", verifiedEmail: "vera@client.com" });
    // a link recipient is addressed but NOT email-verified (§9)
    expect(all.get(addressed)!).toMatchObject({ recipientEmail: "lena@client.com", verifiedEmail: null });

    expect((await listResponses(formId, { filter: "all", verified: "yes" })).map((r) => r.id)).toEqual([verified]);
    expect((await listResponses(formId, { filter: "all", verified: "no" })).map((r) => r.id).sort()).toEqual([addressed, anon].sort());
    expect((await listResponses(formId, { filter: "all", recipientId: vera.id })).map((r) => r.id)).toEqual([verified]);
    expect((await listResponses(formId, { filter: "all", recipientId: lena.id })).map((r) => r.id)).toEqual([addressed]);

    // detail of an addressed response names the recipient — stored email, unmasked
    const detail = await getResponseDetail(formId, verified);
    expect(detail?.recipient).toEqual({ email: "vera@client.com", authMode: "otp", status: "submitted" });
    expect(detail?.response.verifiedEmail).toBe("vera@client.com");
    expect(detail?.revisions).toEqual([]);
    expect((await getResponseDetail(formId, anon))?.recipient).toBeNull();

    // §10: hard delete nulls the surviving row → sentinel; a swept-away row names nothing
    await sql`UPDATE recipients SET email = NULL WHERE id = ${lena.id}`;
    await sql`DELETE FROM recipients WHERE id = ${vera.id}`;
    const after = new Map((await listResponses(formId, { filter: "all" })).map((r) => [r.id, r]));
    expect(after.get(addressed)!.recipientEmail).toBe("recipient (purged)");
    expect(after.get(verified)!).toMatchObject({ recipientEmail: null, verifiedEmail: "vera@client.com" });
    expect((await getResponseDetail(formId, addressed))?.recipient).toEqual({ email: null, authMode: "link", status: "submitted" });
    expect((await getResponseDetail(formId, verified))?.recipient).toBeNull();
  });

  it("detail carries revisions from respondent edits — newest first, labels from the pinned definition", async () => {
    const editableDef = {
      schemaVersion: 1,
      pages: [{ id: "p1" }],
      fields: [
        { id: "name", key: "name", type: "short_text", label: "Your name", pageId: "p1", required: true, validation: {} },
        { id: "note", key: "note", type: "short_text", label: "Note", pageId: "p1", validation: {} },
      ],
      screens: { thankYou: { title: "Thanks" } },
      settings: { editing: { enabled: true, windowDays: 30 } },
    };
    const { formId } = await importDefinition(editableDef as never, { key: "admed", name: "Admin Edits", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const d = await createDraft({ formKey: "admed", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`;
    const r = await submitDraft(d.resumeToken, { answers: { name: "Anna", note: "first" } } as never, { nowDate: "2026-08-20" });
    if (!r.ok) throw new Error(r.code);

    const req = new Request("https://x");
    const t1 = new Date();
    const e1 = await rightsEdit(deriveRightsToken(d.responseId), req, { answers: { name: "Anna", note: "second" } } as never, t1);
    if (!e1.ok) throw new Error(e1.code);
    const t2 = new Date(t1.getTime() + 5_000);
    const e2 = await rightsEdit(e1.rightsToken, req, { answers: { name: "Annika", note: "third" } } as never, t2);
    if (!e2.ok) throw new Error(e2.code);

    const detail = await getResponseDetail(formId, d.responseId);
    expect(detail).not.toBeNull();
    if (!detail) return;
    expect(detail.revisions.map((rev) => rev.editedAt)).toEqual([t2.toISOString(), t1.toISOString()]);
    // newest first: the top revision holds the state the FIRST edit wrote
    expect(detail.revisions[0].answers).toEqual([
      { fieldKey: "name", label: "Your name", text: "Anna" },
      { fieldKey: "note", label: "Note", text: "second" },
    ]);
    expect(detail.revisions[1].answers).toEqual([
      { fieldKey: "name", label: "Your name", text: "Anna" },
      { fieldKey: "note", label: "Note", text: "first" },
    ]);

    // a fieldId the pinned definition no longer knows: stored key + raw JSON ride along
    await sql`INSERT INTO response_revisions (id, response_id, answers, edited_at)
              VALUES ('rev_admunknown00', ${d.responseId}, ${JSON.stringify([{ fieldId: "gone", fieldKey: "gone_key", value: { x: 1 } }])}::jsonb, ${new Date(t1.getTime() + 10_000).toISOString()}::timestamptz)`;
    const again = await getResponseDetail(formId, d.responseId);
    expect(again?.revisions).toHaveLength(3);
    expect(again?.revisions[0].answers).toEqual([{ fieldKey: "gone_key", label: "gone_key", text: '{"x":1}' }]);
  });
});

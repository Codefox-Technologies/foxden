import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "@/lib/test/db";
import { db, sql } from "@/lib/db/client";
import { destinations } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { encryptSecret } from "@/lib/crypto/secretbox";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { rightsEdit } from "@/lib/responses/rights";
import { deriveRightsToken } from "@/lib/responses/tokens";
import { putObject } from "@/lib/storage";
import { signedFilePath } from "@/lib/files/signed-url";
import { addRecipients, listRecipients } from "@/lib/recipients/service";
import { deriveRecipientToken } from "@/lib/recipients/tokens";
import { requestOtp, verifyOtp } from "@/lib/recipients/otp";
import { clearSentMailbox, sentMailbox } from "@/lib/email/transport";
import { GET as getRights, PUT as putRights, DELETE as deleteRights } from "@/app/api/public/rights/[token]/route";
import { POST as postDownload } from "@/app/api/public/rights/[token]/download/route";
import { GET as getFile } from "@/app/api/public/files/[id]/route";
import { POST as postRecipientDrafts } from "@/app/api/public/r/[token]/drafts/route";
import { POST as postSubmit } from "@/app/api/public/drafts/[token]/submit/route";

const ORIGIN = process.env.BASE_URL!; // int-setup guarantees a value
const ACTOR = { type: "user", id: "usr_test" } as const;

// name is required; ghost is hidden-by-default (never visible — no show rule);
// src is a declared hidden field; settings.editing rides INSIDE the definition
// (PortableSettings — snapshots at publish).
const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "name", key: "name", type: "short_text", label: "Name", pageId: "p1", required: true, validation: {} },
    { id: "note", key: "note", type: "short_text", label: "Note", pageId: "p1", validation: {} },
    { id: "att", key: "att", type: "file_upload", label: "Attachments", pageId: "p1", validation: {} },
    { id: "ghost", key: "ghost", type: "short_text", label: "Ghost", pageId: "p1", hiddenByDefault: true, validation: {} },
  ],
  hiddenFields: ["src"],
  // An edit can hide the stored upload: "no files" in the note hides att.
  logic: [{ id: "r_att", when: { all: [{ source: "field:note", operator: "is", value: "no files" }] }, then: [{ action: "hide", fieldId: "att" }] }],
  screens: { thankYou: { title: "Thanks" } },
  settings: { editing: { enabled: true, windowDays: 30 } },
};

// 198.51.100.0/24 (TEST-NET-2) — unique per request so the shared "submit"
// token bucket never couples tests in this file (or others in the process).
let ipSeq = 0;
const nextIp = () => `198.51.100.${(ipSeq++ % 240) + 10}`;

const auth = (session?: string): Record<string, string> => (session ? { authorization: `Respondent ${session}` } : {});

let seq = 0;
async function fixture(opts: { editable?: boolean; hidden?: Record<string, string>; utm?: Record<string, string> } = {}) {
  const definition = (opts.editable ?? true) ? def : { ...def, settings: {} };
  const { formId } = await importDefinition(definition as never, { key: "edform", name: "Edit Form", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  const d = await createDraft({ formKey: "edform", hidden: opts.hidden ?? {}, utm: opts.utm ?? {} });
  if ("error" in d) throw new Error(d.error);
  await sql`UPDATE responses SET started_at = now() - interval '10 seconds' WHERE id = ${d.responseId}`;
  const fileId = `fil_edit${String(seq++).padStart(11, "0")}`;
  const storageKey = `files/${d.responseId}/${fileId}`;
  await sql`INSERT INTO files (id, response_id, field_id, storage_key, name, size, declared_mime)
            VALUES (${fileId}, ${d.responseId}, 'att', ${storageKey}, 'a.txt', 3, 'text/plain')`;
  await putObject(storageKey, Buffer.from("abc"));
  const r = await submitDraft(d.resumeToken, { answers: { name: "Anna", note: "hello", att: [fileId] } } as never, { nowDate: "2026-08-23" });
  if (!r.ok) throw new Error(r.code);
  return { formId, responseId: d.responseId, resumeToken: d.resumeToken, fileId, storageKey, token: deriveRightsToken(d.responseId) };
}

const view = (token: string, session?: string) =>
  getRights(new Request(`https://x/api/public/rights/${token}`, { headers: { origin: ORIGIN, ...auth(session) } }), { params: Promise.resolve({ token }) });
const edit = (token: string, answers: unknown, opts: { session?: string; extra?: Record<string, unknown> } = {}) =>
  putRights(
    new Request(`https://x/api/public/rights/${token}`, {
      method: "PUT",
      headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": nextIp(), ...auth(opts.session) },
      body: JSON.stringify({ answers, ...(opts.extra ?? {}) }),
    }),
    { params: Promise.resolve({ token }) },
  );
const del = (token: string, session?: string) =>
  deleteRights(new Request(`https://x/api/public/rights/${token}`, { method: "DELETE", headers: { origin: ORIGIN, ...auth(session) } }), { params: Promise.resolve({ token }) });
const download = (token: string, session?: string) =>
  postDownload(new Request(`https://x/api/public/rights/${token}/download`, { method: "POST", headers: { origin: ORIGIN, ...auth(session) } }), { params: Promise.resolve({ token }) });

beforeEach(async () => {
  await resetDb();
  clearSentMailbox();
});

describe("PUT /rights/{token} — edit, revisions, rotation (§6/§10)", () => {
  it("stores a revision of the prior answers, rewrites the answers, rotates the token; old links die", async () => {
    const f = await fixture();
    const t0 = f.token;

    const res = await edit(t0, { name: "Anna B", note: "updated" });
    expect(res.status).toBe(200);
    const body = await res.json();
    const t1 = deriveRightsToken(f.responseId, 1);
    expect(body.rightsToken).toBe(t1);
    expect(body.rightsToken).not.toBe(t0);
    expect(body.rightsUrl).toContain(`/rights/${t1}`);
    expect(body.editedAt).toBeTruthy();

    // rotation invalidated the old link (§10)
    const dead = await view(t0);
    expect(dead.status).toBe(404);
    expect(await dead.json()).toEqual({ code: "rights_not_found" });

    // the new link shows the edit, and the edit surface's keys
    const v = await view(t1);
    expect(v.status).toBe(200);
    const vb = await v.json();
    expect(vb.answers.find((a: { fieldKey: string }) => a.fieldKey === "name").text).toBe("Anna B");
    expect(vb.answers.find((a: { fieldKey: string }) => a.fieldKey === "note").text).toBe("updated");
    expect(vb.editable).toBe(true);
    expect(vb.values).toMatchObject({ name: "Anna B", note: "updated", att: [f.fileId] });
    expect(vb.definition.fields.map((x: { id: string }) => x.id)).toEqual(["name", "note", "att", "ghost"]);

    const [row] = await sql`SELECT status, edited_at, rights_rotation FROM responses WHERE id = ${f.responseId}`;
    expect(row.status).toBe("edited");
    expect(row.edited_at).not.toBeNull();
    expect(row.rights_rotation).toBe(1);

    // the revision holds the ORIGINAL values
    const revs = await sql`SELECT answers FROM response_revisions WHERE response_id = ${f.responseId}`;
    expect(revs).toHaveLength(1);
    const prior = revs[0].answers as { fieldId: string; fieldKey: string; value: unknown }[];
    expect(prior.find((a) => a.fieldId === "name")).toMatchObject({ fieldKey: "name", value: "Anna" });
    expect(prior.find((a) => a.fieldId === "note")).toMatchObject({ fieldKey: "note", value: "hello" });

    // respondent audit, ids/counts only; this fixture has NO destinations, so
    // the response.edited emission has nothing to fan out to — zero deliveries.
    const audits = await sql`SELECT actor_type, target_type, target_id, meta FROM audit_events WHERE action = 'response.edit'`;
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actor_type: "respondent", target_type: "response", target_id: f.responseId });
    expect(audits[0].meta).toEqual({ formId: f.formId, revision: 1 });
    expect((await sql`SELECT count(*)::int AS n FROM deliveries`)[0].n).toBe(0);

    // second edit: T2, two revisions, T1 dead; the second revision holds the first edit
    const res2 = await edit(t1, { name: "Anna C", note: "again" });
    expect(res2.status).toBe(200);
    const t2 = deriveRightsToken(f.responseId, 2);
    expect((await res2.json()).rightsToken).toBe(t2);
    expect((await view(t1)).status).toBe(404);
    expect((await view(t2)).status).toBe(200);
    const revs2 = await sql`SELECT answers FROM response_revisions WHERE response_id = ${f.responseId} ORDER BY edited_at`;
    expect(revs2).toHaveLength(2);
    expect((revs2[1].answers as { fieldId: string; value: unknown }[]).find((a) => a.fieldId === "note")?.value).toBe("updated");
  });

  it("§12 immutability: smuggled body keys never touch recipientId/verifiedEmail/hidden/utm/meta", async () => {
    const f = await fixture({ hidden: { src: "mail" }, utm: { utm_source: "news" } });
    const [before] = await sql`SELECT recipient_id, verified_email, hidden, utm, meta FROM responses WHERE id = ${f.responseId}`;
    expect(before.hidden).toEqual({ src: "mail" });
    expect(before.utm).toEqual({ utm_source: "news" });

    const res = await edit(f.token, { name: "Anna B" }, {
      extra: { hidden: { src: "evil" }, utm: { utm_source: "evil" }, meta: { pwn: true }, verifiedEmail: "a@b.c", recipientId: "rcp_evil" },
    });
    expect(res.status).toBe(200); // extra keys are structurally ignored — the body schema is { answers }

    const [after] = await sql`SELECT recipient_id, verified_email, hidden, utm, meta FROM responses WHERE id = ${f.responseId}`;
    expect(after).toEqual(before);
  });

  it("re-runs submit's validation against the pinned version: hidden-field answer → hidden_field_answered", async () => {
    const f = await fixture();
    const res = await edit(f.token, { name: "Anna", ghost: "boo" });
    expect(res.status).toBe(422);
    const b = await res.json();
    expect(b.code).toBe("hidden_field_answered");
    expect(b.issues).toEqual([{ fieldId: "ghost", code: "hidden_field_answered" }]);
    // nothing changed: no rotation, no revision, answers intact
    expect((await view(f.token)).status).toBe(200);
    expect((await sql`SELECT count(*)::int AS n FROM response_revisions`)[0].n).toBe(0);
    const [row] = await sql`SELECT status, rights_rotation FROM responses WHERE id = ${f.responseId}`;
    expect(row).toMatchObject({ status: "submitted", rights_rotation: 0 });
  });

  it("missing required visible field → required_missing", async () => {
    const f = await fixture();
    const res = await edit(f.token, { note: "only the optional one" });
    expect(res.status).toBe(422);
    const b = await res.json();
    expect(b.code).toBe("required_missing");
    expect(b.issues).toEqual([{ fieldId: "name", code: "required_missing" }]);
  });

  it("file_upload: incoming ids are DISCARDED; the stored file answer rides along verbatim (ruling 10)", async () => {
    const f = await fixture();
    const res = await edit(f.token, { name: "Anna B", att: ["fil_foreign000000000"] });
    expect(res.status).toBe(200);
    const t1 = deriveRightsToken(f.responseId, 1);
    const vb = await (await view(t1)).json();
    expect(vb.values.att).toEqual([f.fileId]);
    const [attRow] = await sql`SELECT value FROM answers WHERE response_id = ${f.responseId} AND field_id = 'att'`;
    expect(attRow.value).toEqual([f.fileId]);
  });

  it("an edit that hides the stored upload drops it instead of failing as hidden_field_answered", async () => {
    const f = await fixture();
    const res = await edit(f.token, { name: "Anna", note: "no files" });
    expect(res.status).toBe(200);
    expect(await sql`SELECT id FROM answers WHERE response_id = ${f.responseId} AND field_id = 'att'`).toHaveLength(0);
    // the prior answers, file included, are in the revision
    const [rev] = await sql`SELECT answers FROM response_revisions WHERE response_id = ${f.responseId}`;
    expect((rev.answers as { fieldId: string }[]).map((a) => a.fieldId)).toContain("att");
  });

  it("editing not enabled on the pinned version → 409 editing_disabled; view says editable:false with no definition/values", async () => {
    const f = await fixture({ editable: false });
    const res = await edit(f.token, { name: "Anna B" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "editing_disabled" });
    const vb = await (await view(f.token)).json();
    expect(vb.editable).toBe(false);
    expect(vb.definition).toBeUndefined();
    expect(vb.values).toBeUndefined();
  });

  it("window expired (submittedAt 31 days back, 30-day window) → 409; edits never extend the window", async () => {
    const f = await fixture();
    await sql`UPDATE responses SET submitted_at = now() - interval '31 days' WHERE id = ${f.responseId}`;
    const res = await edit(f.token, { name: "Anna B" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "editing_disabled" });
    const vb = await (await view(f.token)).json();
    expect(vb.editable).toBe(false);
  });

  it("deleted response → 410 response_deleted", async () => {
    const f = await fixture();
    await sql`UPDATE responses SET deleted_at = now() WHERE id = ${f.responseId}`;
    const res = await edit(f.token, { name: "Anna B" });
    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({ code: "response_deleted" });
  });

  it("concurrent edits on one token: one winner, the loser rights_not_found; ONE revision, rotation 1 (rotation guard, ruling 17)", async () => {
    const f = await fixture();
    // Deterministic interleaving: hold the response row FOR UPDATE so BOTH
    // edits load rotation 0 and enter their transactions before either can
    // commit — then release and let the rotation guard pick exactly one.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const lockHeld = sql.begin(async (tx) => {
      await tx`SELECT id FROM responses WHERE id = ${f.responseId} FOR UPDATE`;
      await gate;
    });
    const results = Promise.all([
      rightsEdit(f.token, new Request("https://x/"), { answers: { name: "Race A", note: "a" } }),
      rightsEdit(f.token, new Request("https://x/"), { answers: { name: "Race B", note: "b" } }),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 400)); // both edits now inside their TXs, blocked on the row
    release();
    await lockHeld;
    const [a, b] = await results;

    const winners = [a, b].filter((r) => r.ok);
    const losers = [a, b].filter((r) => !r.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toEqual([{ ok: false, code: "rights_not_found" }]);
    expect((await sql`SELECT count(*)::int AS n FROM response_revisions`)[0].n).toBe(1);
    const [row] = await sql`SELECT status, rights_rotation FROM responses WHERE id = ${f.responseId}`;
    expect(row).toMatchObject({ status: "edited", rights_rotation: 1 });
  });

  it("an edit on a form with a subscribed webhook leaves one response.edited delivery", async () => {
    const f = await fixture();
    await db.insert(destinations).values({
      id: newId("dst"),
      formId: f.formId,
      type: "webhook",
      config: { type: "webhook", url: "http://127.0.0.1:9/hook", events: ["response.edited"], secretEnc: encryptSecret("whsec_test_0123456789abcdef"), profile: "den" },
    });
    expect((await edit(f.token, { name: "Anna B", note: "x" })).status).toBe(200);
    const rows = await sql`SELECT event, status, response_id FROM deliveries`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ event: "response.edited", status: "pending", response_id: f.responseId });
  });

  it("a spam-flagged response edits without emitting response.edited; after operator accept the next edit emits (§9)", async () => {
    const f = await fixture();
    await db.insert(destinations).values({
      id: newId("dst"),
      formId: f.formId,
      type: "webhook",
      config: { type: "webhook", url: "http://127.0.0.1:9/hook", events: ["response.edited", "response.deleted"], secretEnc: encryptSecret("whsec_test_0123456789abcdef"), profile: "den" },
    });
    // flagged-at-submit state (§9), set directly — the flag alone drives exclusion
    await sql`UPDATE responses SET suspected_spam = true WHERE id = ${f.responseId}`;

    expect((await edit(f.token, { name: "Anna B", note: "x" })).status).toBe(200);
    expect((await sql`SELECT count(*)::int AS n FROM deliveries`)[0].n).toBe(0);

    // operator accept clears the flag (acceptResponseAction's UPDATE) — post-accept edits emit again
    await sql`UPDATE responses SET suspected_spam = false WHERE id = ${f.responseId}`;
    expect((await edit(deriveRightsToken(f.responseId, 1), { name: "Anna C", note: "y" })).status).toBe(200);
    const rows = await sql`SELECT event, status, response_id FROM deliveries`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ event: "response.edited", status: "pending", response_id: f.responseId });
  });

  it("idempotent-submit interplay: repeating the ORIGINAL submit after an edit hands out no rights link", async () => {
    const f = await fixture();
    expect((await edit(f.token, { name: "Anna B", note: "x2" })).status).toBe(200);
    // The resume link is in old emails and browser history: it must never mint the link the edit replaced it with.
    const again = await submitDraft(f.resumeToken, { answers: { name: "Anna", note: "hello", att: [f.fileId] } } as never, { nowDate: "2026-08-23" });
    expect(again).toEqual({ ok: false, code: "already_submitted" });
  });
});

/** The 6-digit code from the newest suppressed email. */
function lastCode(): string {
  const m = /\b(\d{6})\b/.exec(sentMailbox[sentMailbox.length - 1].text);
  if (!m) throw new Error("no 6-digit code in the last email");
  return m[1];
}

/** requestOtp + verifyOtp → a live respondent session token. */
async function otpSession(recipientId: string): Promise<string> {
  const r = await requestOtp(recipientId);
  if (!r.ok) throw new Error(r.code);
  const v = await verifyOtp(recipientId, lastCode());
  if (!v.ok) throw new Error(v.code);
  return v.session;
}

/** OTP recipient → verified session → draft + submit over the routes; the response carries verifiedEmail. */
async function otpFixture() {
  const { formId } = await importDefinition(def as never, { key: "edotp", name: "Edit OTP Form", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  await addRecipients(formId, ACTOR, [{ email: "anna@client.com" }], { authMode: "otp", singleUse: false });
  const [recipient] = await listRecipients(formId);
  const session = await otpSession(recipient.id);
  const rToken = deriveRecipientToken(recipient.id);
  const dr = await postRecipientDrafts(
    new Request(`https://x/api/public/r/${rToken}/drafts`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": nextIp(), ...auth(session) },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ token: rToken }) },
  );
  if (dr.status !== 200 && dr.status !== 201) throw new Error(`drafts POST → ${dr.status}`);
  const { resumeToken, responseId } = await dr.json();
  await sql`UPDATE responses SET started_at = now() - interval '10 seconds' WHERE id = ${responseId}`;
  const sub = await postSubmit(
    new Request(`https://x/api/public/drafts/${resumeToken}/submit`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": nextIp(), ...auth(session) },
      body: JSON.stringify({ answers: { name: "Anna", note: "hi" } }),
    }),
    { params: Promise.resolve({ token: resumeToken }) },
  );
  if (sub.status !== 201) throw new Error(`submit → ${sub.status}`);
  // fail fast if the fixture ever stops stamping verifiedEmail — the whole matrix would go vacuous
  const [row] = await sql`SELECT verified_email FROM responses WHERE id = ${responseId}`;
  if (row.verified_email !== "anna@client.com") throw new Error("fixture rot: verifiedEmail not stamped");
  return { formId, recipientId: recipient.id as string, responseId: responseId as string, session, token: deriveRightsToken(responseId) };
}

describe("step-up on rights entry points (ruling 8 — verifiedEmail responses)", () => {
  beforeEach(async () => {
    await resetDb();
    clearSentMailbox();
  });

  it("no session → 401 otp_required on view, edit, download, delete", async () => {
    const f = await otpFixture();
    for (const res of [await view(f.token), await edit(f.token, { name: "X" }), await download(f.token), await del(f.token)]) {
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ code: "otp_required" });
    }
    // and nothing happened
    const [row] = await sql`SELECT status, deleted_at, rights_rotation FROM responses WHERE id = ${f.responseId}`;
    expect(row).toMatchObject({ status: "submitted", deleted_at: null, rights_rotation: 0 });
  });

  it("a 16-minute-old session is stale (> RIGHTS_STEPUP_MAX_AGE_MS) → 401", async () => {
    const f = await otpFixture();
    await sql`UPDATE respondent_sessions SET created_at = now() - interval '16 minutes'`;
    for (const res of [await view(f.token, f.session), await edit(f.token, { name: "X" }, { session: f.session }), await download(f.token, f.session), await del(f.token, f.session)]) {
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ code: "otp_required" });
    }
  });

  it("a fresh session for the WRONG recipient → 401", async () => {
    const f = await otpFixture();
    await addRecipients(f.formId, ACTOR, [{ email: "bella@client.com" }], { authMode: "otp", singleUse: false });
    const bella = (await listRecipients(f.formId)).find((r) => r.email === "bella@client.com")!;
    const other = await otpSession(bella.id);
    for (const res of [await view(f.token, other), await edit(f.token, { name: "X" }, { session: other }), await download(f.token, other), await del(f.token, other)]) {
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ code: "otp_required" });
    }
  });

  it("fresh + matching unlocks all four", async () => {
    const f = await otpFixture();
    expect((await view(f.token, f.session)).status).toBe(200);
    expect((await download(f.token, f.session)).status).toBe(200);
    const e = await edit(f.token, { name: "Anna B", note: "edited" }, { session: f.session });
    expect(e.status).toBe(200);
    const t1 = (await e.json()).rightsToken;
    expect(t1).toBe(deriveRightsToken(f.responseId, 1));
    const d = await del(t1, f.session);
    expect(d.status).toBe(200);
    expect(await d.json()).toEqual({ deleted: true });
  });
});

describe("files route — tombstoned response's files go dark (follow-up b)", () => {
  beforeEach(resetDb);

  it("valid signed URL → 404 while tombstoned; restore brings the file back", async () => {
    const f = await fixture();
    const path = signedFilePath(f.fileId);
    const serve = () => getFile(new Request(`https://x${path}`), { params: Promise.resolve({ id: f.fileId }) });

    expect((await serve()).status).toBe(200);

    await sql`UPDATE responses SET deleted_at = now() WHERE id = ${f.responseId}`;
    const dark = await serve();
    expect(dark.status).toBe(404);
    expect(await dark.json()).toEqual({ code: "file_not_found" }); // the uniform body — no oracle

    await sql`UPDATE responses SET deleted_at = NULL WHERE id = ${f.responseId}`;
    const back = await serve();
    expect(back.status).toBe(200);
    expect(Buffer.from(await back.arrayBuffer()).toString()).toBe("abc");
  });
});

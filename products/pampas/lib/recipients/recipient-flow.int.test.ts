import { beforeEach, describe, expect, it } from "vitest";
import { sql } from "@/lib/db/client";
import { resetDb } from "@/lib/test/db";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { hashToken } from "@/lib/responses/tokens";
import { readDraft, saveDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { clearSentMailbox, sentMailbox } from "@/lib/email/transport";
import { addRecipients, deleteRecipient, listRecipients } from "./service";
import { getResponseDetail, listResponses } from "@/lib/responses/admin";
import { rightsView } from "@/lib/responses/rights";
import { deriveRightsToken } from "@/lib/responses/tokens";
import { enqueueCsvExport, runCsvExport } from "@/lib/exports/run";
import { getObject } from "@/lib/storage";
import { POST as postDraftSubmit } from "@/app/api/public/drafts/[token]/submit/route";
import { deriveRecipientResumeToken, deriveRecipientToken } from "./tokens";
import { requestOtp, verifyOtp } from "./otp";
import { GET as getRecipient } from "@/app/api/public/r/[token]/route";
import { POST as postRecipientDrafts } from "@/app/api/public/r/[token]/drafts/route";
import { GET as getDraftRoute, PUT as putDraft } from "@/app/api/public/drafts/[token]/route";

const ACTOR = { type: "user", id: "usr_test" } as const;
const ORIGIN = process.env.BASE_URL!; // int-setup guarantees a value

// "note" matches a NON-prefillable field, "ghost" matches nothing — only
// "name" (prefillable) may come back as prefill; "src" is a hidden field.
const PREFILL = { name: "Anna Client", note: "sneaky", src: "crm", ghost: "nobody" };

const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  hiddenFields: ["src"],
  fields: [
    { id: "name", key: "name", type: "short_text", label: "Name", pageId: "p1", prefillable: true, validation: {} },
    { id: "note", key: "note", type: "short_text", label: "Note", pageId: "p1", validation: {} },
  ],
  screens: { thankYou: { title: "Thanks" } },
};

async function fixture(opts: { authMode?: "link" | "otp"; singleUse?: boolean; expiresAt?: Date } = {}) {
  const { formId } = await importDefinition(def as never, { key: "rcpf", name: "Recipient Form", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  await addRecipients(formId, ACTOR, [{ email: "anna@client.com" }], {
    authMode: opts.authMode ?? "link",
    singleUse: opts.singleUse ?? false,
    expiresAt: opts.expiresAt,
    prefill: PREFILL,
  });
  const [row] = await listRecipients(formId);
  return { formId, recipientId: row.id, token: deriveRecipientToken(row.id) };
}

const getR = (token: string, headers: Record<string, string> = {}) =>
  getRecipient(
    new Request(`https://x/api/public/r/${token}`, { headers: { origin: ORIGIN, ...headers } }),
    { params: Promise.resolve({ token }) },
  );

const postDrafts = (token: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  postRecipientDrafts(
    new Request(`https://x/api/public/r/${token}/drafts`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ token }) },
  );

/** Every object key anywhere in a JSON payload — the no-prefill-on-GET probe. */
function keysDeep(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) for (const x of v) keysDeep(x, out);
  else if (v !== null && typeof v === "object") {
    for (const [k, val] of Object.entries(v)) { out.push(k); keysDeep(val, out); }
  }
  return out;
}

/** The 6-digit code from the newest suppressed email. */
function lastCode(): string {
  const m = /\b(\d{6})\b/.exec(sentMailbox[sentMailbox.length - 1].text);
  if (!m) throw new Error("no 6-digit code in the last email");
  return m[1];
}

beforeEach(async () => {
  await resetDb();
  clearSentMailbox();
});

describe("GET /r/{token} — link recipients", () => {
  it("serves the public form payload with no prefill key or value anywhere, recording nothing", async () => {
    const { formId, token } = await fixture();
    const res = await getR(token, { "x-forwarded-for": "203.0.113.10" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, max-age=0");
    const body = await res.json();
    expect(body.authMode).toBe("link");
    expect(body.status).toBe("created");
    expect(body.form.definition.fields).toHaveLength(2);
    expect(body.form.honeypot).toMatch(/^hp_[0-9a-f]{12}$/);
    expect(body.form.closed).toBe(false);
    // no-oracle §6: prefill is delivered ONLY by the drafts POST
    expect(keysDeep(body)).not.toContain("prefill");
    expect(JSON.stringify(body)).not.toContain("Anna Client");
    // a GET records nothing — no status flip
    const [row] = await listRecipients(formId);
    expect(row.status).toBe("created");
  });

  it("answers 410 recipient_expired for an expired recipient and a uniform 404 for an unknown token", async () => {
    const { token } = await fixture({ expiresAt: new Date(Date.now() - 1000) });
    const expired = await getR(token, { "x-forwarded-for": "203.0.113.12" });
    expect(expired.status).toBe(410);
    expect(await expired.json()).toEqual({ code: "recipient_expired" });

    const unknown = await getR("not-a-token", { "x-forwarded-for": "203.0.113.12" });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ code: "recipient_not_found" });
  });
});

describe("POST /r/{token}/drafts — create-or-return", () => {
  it("creates the draft with prefillable-only prefill, server-won hidden, derived resume token, and flips to opened", async () => {
    const { formId, recipientId, token } = await fixture();
    const res = await postDrafts(token, { hidden: { src: "attacker", ghost: "x" } }, { "x-forwarded-for": "203.0.113.20" });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.prefill).toEqual({ name: "Anna Client" });
    expect(body.versionNumber).toBe(1);
    expect(body.testMode).toBe(false);
    expect(body.resumeToken).toBe(deriveRecipientResumeToken(body.responseId));

    const [row] = await sql`SELECT recipient_id, hidden, resume_token_hash FROM responses WHERE id = ${body.responseId}`;
    expect(row.recipient_id).toBe(recipientId);
    // the recipient's server-set hidden value wins over the request's (§5)
    expect(row.hidden).toEqual({ src: "crm" });
    expect(row.resume_token_hash).toBe(hashToken(body.resumeToken));

    const [r] = await listRecipients(formId);
    expect(r.status).toBe("opened");
  });

  it("a second POST returns the SAME draft: 200, same resumeToken, one response row", async () => {
    const { token } = await fixture();
    const first = await postDrafts(token, {}, { "x-forwarded-for": "203.0.113.21" });
    expect(first.status).toBe(201);
    const b1 = await first.json();

    const second = await postDrafts(token, {}, { "x-forwarded-for": "203.0.113.21" });
    expect(second.status).toBe(200);
    const b2 = await second.json();
    expect(b2.resumeToken).toBe(b1.resumeToken);
    expect(b2.responseId).toBe(b1.responseId);
    expect(b2.prefill).toEqual({ name: "Anna Client" });

    const [{ n }] = await sql`SELECT count(*)::int AS n FROM responses`;
    expect(n).toBe(1);
  });

  it("singleUse recipient with a submitted response: GET and POST both answer 410 link_used", async () => {
    const { token } = await fixture({ singleUse: true });
    const created = await postDrafts(token, {}, { "x-forwarded-for": "203.0.113.22" });
    const { resumeToken } = await created.json();
    const sub = await submitDraft(resumeToken, { answers: { name: "Anna" } } as never, { nowDate: "2026-08-23" });
    if (!sub.ok) throw new Error(sub.code);

    const g = await getR(token, { "x-forwarded-for": "203.0.113.22" });
    expect(g.status).toBe(410);
    expect(await g.json()).toEqual({ code: "link_used" });

    const p = await postDrafts(token, {}, { "x-forwarded-for": "203.0.113.22" });
    expect(p.status).toBe(410);
    expect(await p.json()).toEqual({ code: "link_used" });
  });

  it("answers 410 recipient_expired and a uniform 404 exactly like the GET", async () => {
    const { token } = await fixture({ expiresAt: new Date(Date.now() - 1000) });
    const expired = await postDrafts(token, {}, { "x-forwarded-for": "203.0.113.23" });
    expect(expired.status).toBe(410);
    expect(await expired.json()).toEqual({ code: "recipient_expired" });

    const unknown = await postDrafts("not-a-token", {}, { "x-forwarded-for": "203.0.113.23" });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ code: "recipient_not_found" });
  });
});

describe("token namespaces (§12)", () => {
  it("a recipient token presented as a resume token on PUT /drafts/{token} answers 404 draft_not_found", async () => {
    const { token } = await fixture();
    const res = await putDraft(
      new Request(`https://x/api/public/drafts/${token}`, {
        method: "PUT",
        headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": "203.0.113.24" },
        body: JSON.stringify({ answers: {}, currentPageId: "p1", updatedAt: new Date().toISOString() }),
      }),
      { params: Promise.resolve({ token }) },
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ code: "draft_not_found" });
  });
});

describe("otp recipients", () => {
  it("GET without a session answers EXACTLY { authMode, maskedEmail } — the no-oracle gate", async () => {
    const { token } = await fixture({ authMode: "otp" });
    const res = await getR(token, { "x-forwarded-for": "203.0.113.30" });
    expect(res.status).toBe(200);
    // toEqual is exact: any extra key (definition, status, prefill…) fails
    expect(await res.json()).toEqual({ authMode: "otp", maskedEmail: "a***@client.com" });
  });

  it("POST drafts without a session (absent or garbage) answers one code: 401 respondent_session_expired", async () => {
    const { token } = await fixture({ authMode: "otp" });
    for (const headers of [{}, { authorization: "Respondent bogus" }] as Record<string, string>[]) {
      const res = await postDrafts(token, {}, { "x-forwarded-for": "203.0.113.31", ...headers });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ code: "respondent_session_expired" });
    }
  });

  it("with a session: POST creates the draft and attaches it to the session; GETs serve the definition", async () => {
    const { recipientId, token } = await fixture({ authMode: "otp" });
    await requestOtp(recipientId);
    const v = await verifyOtp(recipientId, lastCode());
    if (!v.ok) throw new Error(v.code);
    const auth = { authorization: `Respondent ${v.session}` };

    const res = await postDrafts(token, {}, { "x-forwarded-for": "203.0.113.32", ...auth });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.prefill).toEqual({ name: "Anna Client" });
    const [srow] = await sql`SELECT response_id FROM respondent_sessions`;
    expect(srow.response_id).toBe(body.responseId);

    const g = await getR(token, { "x-forwarded-for": "203.0.113.32", ...auth });
    expect(g.status).toBe(200);
    const gb = await g.json();
    expect(gb.authMode).toBe("otp");
    expect(gb.form.definition.fields).toHaveLength(2);
    expect(gb.verifiedEmail).toBe("a***@client.com");

    // the draft read is session-gated for otp recipients — one code either way
    const draftReq = (headers: Record<string, string>) =>
      getDraftRoute(
        new Request(`https://x/api/public/drafts/${body.resumeToken}`, { headers: { origin: ORIGIN, "x-forwarded-for": "203.0.113.32", ...headers } }),
        { params: Promise.resolve({ token: body.resumeToken }) },
      );
    const bare = await draftReq({});
    expect(bare.status).toBe(401);
    expect(await bare.json()).toEqual({ code: "respondent_session_expired" });
    const gated = await draftReq(auth);
    expect(gated.status).toBe(200);
    expect((await gated.json()).status).toBe("draft");
  });
});

describe("readDraft", () => {
  it("returns saved answers + currentPageId; { status: 'submitted' } after submit; null on an unknown token", async () => {
    const { token } = await fixture();
    const created = await postDrafts(token, {}, { "x-forwarded-for": "203.0.113.40" });
    const { resumeToken } = await created.json();
    await saveDraft(resumeToken, { answers: { name: "Anna", note: "partial" }, currentPageId: "p1", updatedAt: new Date().toISOString() });

    const r = await readDraft(resumeToken);
    if (r === null || r.status !== "draft") throw new Error("expected a draft read");
    expect(r.formKey).toBe("rcpf");
    expect(r.versionNumber).toBe(1);
    expect(r.answers).toEqual({ name: "Anna", note: "partial" });
    expect(r.currentPageId).toBe("p1");
    expect(r.definition.fields).toHaveLength(2);
    expect(typeof r.updatedAt).toBe("string");
    expect(typeof r.startedAt).toBe("string");

    // the GET route serves the same read
    const viaRoute = await getDraftRoute(
      new Request(`https://x/api/public/drafts/${resumeToken}`, { headers: { origin: ORIGIN, "x-forwarded-for": "203.0.113.40" } }),
      { params: Promise.resolve({ token: resumeToken }) },
    );
    expect(viaRoute.status).toBe(200);
    expect((await viaRoute.json()).answers).toEqual({ name: "Anna", note: "partial" });

    const sub = await submitDraft(resumeToken, { answers: { name: "Anna" } } as never, { nowDate: "2026-08-23" });
    if (!sub.ok) throw new Error(sub.code);
    expect(await readDraft(resumeToken)).toEqual({ status: "submitted" });

    expect(await readDraft("unknown")).toBeNull();
  });
});

describe("deleting a recipient (the invitation is withdrawn)", () => {
  const putDraftReq = (resumeToken: string) =>
    putDraft(
      new Request(`https://x/api/public/drafts/${resumeToken}`, {
        method: "PUT",
        headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": "203.0.113.50" },
        body: JSON.stringify({ answers: { name: "Anna" }, currentPageId: "p1", updatedAt: new Date().toISOString() }),
      }),
      { params: Promise.resolve({ token: resumeToken }) },
    );
  const submitReq = (resumeToken: string) =>
    postDraftSubmit(
      new Request(`https://x/api/public/drafts/${resumeToken}/submit`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": "203.0.113.50" },
        body: JSON.stringify({ answers: { name: "Anna" } }),
      }),
      { params: Promise.resolve({ token: resumeToken }) },
    );

  it("closes an unfinished draft: link, read, save and submit all answer 410 recipient_withdrawn", async () => {
    const { formId, recipientId, token } = await fixture();
    const created = await postDrafts(token, {}, { "x-forwarded-for": "203.0.113.50" });
    const { resumeToken } = await created.json();
    expect((await putDraftReq(resumeToken)).status).toBe(200);

    await deleteRecipient(formId, ACTOR, recipientId);

    for (const res of [await getR(token, { "x-forwarded-for": "203.0.113.50" }), await postDrafts(token, {}, { "x-forwarded-for": "203.0.113.50" })]) {
      expect(res.status).toBe(410);
      expect(await res.json()).toEqual({ code: "recipient_withdrawn" });
    }
    const read = await getDraftRoute(
      new Request(`https://x/api/public/drafts/${resumeToken}`, { headers: { origin: ORIGIN, "x-forwarded-for": "203.0.113.50" } }),
      { params: Promise.resolve({ token: resumeToken }) },
    );
    expect(read.status).toBe(410);
    expect(await read.json()).toEqual({ code: "recipient_withdrawn" });
    const saved = await putDraftReq(resumeToken);
    expect(saved.status).toBe(410);
    expect(await saved.json()).toEqual({ code: "recipient_withdrawn" });
    const submitted = await submitReq(resumeToken);
    expect(submitted.status).toBe(410);
    expect(await submitted.json()).toEqual({ code: "recipient_withdrawn" });

    // the function-level guard too, for a caller that skips the route's gate
    expect(await submitDraft(resumeToken, { answers: { name: "Anna" } } as never, { nowDate: "2026-08-23" })).toEqual({ ok: false, code: "recipient_withdrawn" });
    const [resp] = await sql`SELECT status FROM responses WHERE resume_token_hash = ${hashToken(resumeToken)}`;
    expect(resp.status).toBe("draft");
  });

  it("an otp recipient's link answers 410 recipient_withdrawn once deleted", async () => {
    const { formId, recipientId, token } = await fixture({ authMode: "otp" });
    await deleteRecipient(formId, ACTOR, recipientId);
    const res = await getR(token, { "x-forwarded-for": "203.0.113.51" });
    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({ code: "recipient_withdrawn" });
  });

  it("keeps a submitted response whole: listed with its sender, readable, exported and on its rights page", async () => {
    const { formId, recipientId, token } = await fixture();
    const created = await postDrafts(token, {}, { "x-forwarded-for": "203.0.113.52" });
    const { resumeToken, responseId } = await created.json();
    const sub = await submitDraft(resumeToken, { answers: { name: "Anna Submitted" } } as never, { nowDate: "2026-08-23" });
    if (!sub.ok) throw new Error(sub.code);

    await deleteRecipient(formId, ACTOR, recipientId);

    // admin list and detail still name the sender
    const list = await listResponses(formId, { filter: "all" });
    expect(list.map((r) => r.id)).toEqual([responseId]);
    expect(list[0].recipientEmail).toBe("anna@client.com");
    const detail = await getResponseDetail(formId, responseId);
    expect(detail?.recipient).toMatchObject({ email: "anna@client.com" });
    const [kept] = await sql`SELECT recipient_id FROM responses WHERE id = ${responseId}`;
    expect(kept.recipient_id).toBe(recipientId);

    // export
    const exportId = await enqueueCsvExport(formId);
    await runCsvExport(exportId);
    expect((await getObject(`exports/${exportId}.csv`)).toString("utf8")).toContain('"Anna Submitted"');

    // the respondent's own links: the resume link still reports it submitted, the rights page still opens
    expect(await readDraft(resumeToken)).toEqual({ status: "submitted" });
    const again = await submitReq(resumeToken);
    expect(again.status).toBe(200);
    const rights = await rightsView(deriveRightsToken(responseId), new Request("https://x"));
    expect(rights.ok).toBe(true);
  });
});

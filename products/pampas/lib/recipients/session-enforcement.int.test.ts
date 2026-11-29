import { beforeEach, describe, expect, it } from "vitest";
import { sql } from "@/lib/db/client";
import { resetDb } from "@/lib/test/db";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { clearSentMailbox, sentMailbox } from "@/lib/email/transport";
import { addRecipients, listRecipients } from "./service";
import { deriveRecipientToken } from "./tokens";
import { requestOtp, verifyOtp } from "./otp";
import { GET as getRecipient } from "@/app/api/public/r/[token]/route";
import { POST as postRecipientDrafts } from "@/app/api/public/r/[token]/drafts/route";
import { GET as getDraft, PUT as putDraft } from "@/app/api/public/drafts/[token]/route";
import { POST as postSubmit } from "@/app/api/public/drafts/[token]/submit/route";
import { POST as postUpload } from "@/app/api/public/uploads/route";
import { PUT as putPart } from "@/app/api/public/uploads/[id]/parts/[n]/route";
import { POST as postComplete } from "@/app/api/public/uploads/[id]/complete/route";

const ACTOR = { type: "user", id: "usr_test" } as const;
const ORIGIN = process.env.BASE_URL!; // int-setup guarantees a value

const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "name", key: "name", type: "short_text", label: "Name", pageId: "p1", validation: {} },
    { id: "cv", key: "cv", type: "file_upload", label: "CV", pageId: "p1", validation: {} },
  ],
  screens: { thankYou: { title: "Thanks" } },
};

async function fixture(opts: { authMode?: "link" | "otp"; singleUse?: boolean } = {}) {
  const { formId } = await importDefinition(def as never, { key: "sesf", name: "Session Form", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  await addRecipients(formId, ACTOR, [{ email: "anna@client.com" }], { authMode: opts.authMode ?? "otp", singleUse: opts.singleUse ?? false });
  const [row] = await listRecipients(formId);
  return { formId, recipientId: row.id, token: deriveRecipientToken(row.id) };
}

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

const auth = (session?: string): Record<string, string> => (session ? { authorization: `Respondent ${session}` } : {});

/** Create-or-return the recipient draft over the route; returns the resume token. */
async function draftFor(token: string, ip: string, session?: string): Promise<{ resumeToken: string; responseId: string }> {
  const res = await postRecipientDrafts(
    new Request(`https://x/api/public/r/${token}/drafts`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": ip, ...auth(session) },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ token }) },
  );
  if (res.status !== 201 && res.status !== 200) throw new Error(`drafts POST → ${res.status}`);
  return res.json();
}

const save = (resumeToken: string, body: unknown, ip: string, session?: string) =>
  putDraft(
    new Request(`https://x/api/public/drafts/${resumeToken}`, {
      method: "PUT",
      headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": ip, ...auth(session) },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ token: resumeToken }) },
  );

const submit = (resumeToken: string, answers: Record<string, unknown>, ip: string, session?: string) =>
  postSubmit(
    new Request(`https://x/api/public/drafts/${resumeToken}/submit`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": ip, ...auth(session) },
      body: JSON.stringify({ answers }),
    }),
    { params: Promise.resolve({ token: resumeToken }) },
  );

const getR = (token: string, ip: string, session?: string) =>
  getRecipient(
    new Request(`https://x/api/public/r/${token}`, { headers: { origin: ORIGIN, "x-forwarded-for": ip, ...auth(session) } }),
    { params: Promise.resolve({ token }) },
  );

const saveBody = (answers: Record<string, unknown>) => ({ answers, currentPageId: "p1", updatedAt: new Date().toISOString() });

async function recipientStatus(formId: string): Promise<string> {
  const [row] = await listRecipients(formId);
  return row.status;
}

beforeEach(async () => {
  await resetDb();
  clearSentMailbox();
});

describe("session enforcement — draft saves (§9)", () => {
  it("otp draft: PUT without (or with another recipient's) session → one 401; with it → 200; the first ANSWERED save flips started", async () => {
    const { formId, recipientId, token } = await fixture();
    const s = await otpSession(recipientId);
    const { resumeToken } = await draftFor(token, "203.0.113.60", s);

    const bare = await save(resumeToken, saveBody({ name: "Anna" }), "203.0.113.60");
    expect(bare.status).toBe(401);
    expect(await bare.json()).toEqual({ code: "respondent_session_expired" });

    // a DIFFERENT recipient's live session is the same single code
    await addRecipients(formId, ACTOR, [{ email: "bella@client.com" }], { authMode: "otp", singleUse: false });
    const bella = (await listRecipients(formId)).find((r) => r.email === "bella@client.com")!;
    const other = await otpSession(bella.id);
    const mismatched = await save(resumeToken, saveBody({ name: "Anna" }), "203.0.113.60", other);
    expect(mismatched.status).toBe(401);
    expect(await mismatched.json()).toEqual({ code: "respondent_session_expired" });

    // rejected saves never flipped anything
    expect((await listRecipients(formId)).find((r) => r.id === recipientId)!.status).toBe("opened");

    // an answerless save is accepted but does NOT flip to started
    const empty = await save(resumeToken, saveBody({}), "203.0.113.60", s);
    expect(empty.status).toBe(200);
    expect((await listRecipients(formId)).find((r) => r.id === recipientId)!.status).toBe("opened");

    const first = await save(resumeToken, saveBody({ name: "Anna" }), "203.0.113.60", s);
    expect(first.status).toBe(200);
    expect((await listRecipients(formId)).find((r) => r.id === recipientId)!.status).toBe("started");
  });
});

describe("session enforcement — uploads (§9)", () => {
  it("otp draft: create/part/complete each demand the session — 401 without, ok with", async () => {
    const { recipientId, token } = await fixture();
    const s = await otpSession(recipientId);
    const { resumeToken, responseId } = await draftFor(token, "203.0.113.61", s);
    await sql`UPDATE responses SET started_at = now() - interval '10 seconds' WHERE id = ${responseId}`;

    const createReq = (session?: string) =>
      postUpload(new Request("https://x/api/public/uploads", {
        method: "POST",
        headers: { origin: ORIGIN, "x-pampas-upload-token": resumeToken, "content-type": "application/json", "x-forwarded-for": "203.0.113.61", ...auth(session) },
        body: JSON.stringify({ fieldId: "cv", name: "hello.txt", type: "text/plain", size: 5 }),
      }));
    const bare = await createReq();
    expect(bare.status).toBe(401);
    expect(await bare.json()).toEqual({ code: "respondent_session_expired" });
    const created = await createReq(s);
    expect(created.status).toBe(201);
    const { uploadId } = await created.json();

    const partReq = (session?: string) =>
      putPart(new Request(`https://x/api/public/uploads/${uploadId}/parts/0`, {
        method: "PUT",
        headers: { origin: ORIGIN, "x-pampas-upload-token": resumeToken, "content-type": "application/octet-stream", "x-forwarded-for": "203.0.113.61", ...auth(session) },
        body: Buffer.from("hello"),
      }), { params: Promise.resolve({ id: uploadId, n: "0" }) });
    const partBare = await partReq();
    expect(partBare.status).toBe(401);
    expect(await partBare.json()).toEqual({ code: "respondent_session_expired" });
    expect((await partReq(s)).status).toBe(200);

    const completeReq = (session?: string) =>
      postComplete(new Request(`https://x/api/public/uploads/${uploadId}/complete`, {
        method: "POST",
        headers: { origin: ORIGIN, "x-pampas-upload-token": resumeToken, "x-forwarded-for": "203.0.113.61", ...auth(session) },
      }), { params: Promise.resolve({ id: uploadId }) });
    const completeBare = await completeReq();
    expect(completeBare.status).toBe(401);
    expect(await completeBare.json()).toEqual({ code: "respondent_session_expired" });
    const done = await completeReq(s);
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ fileId: expect.stringMatching(/^fil_/), name: "hello.txt", size: 5 });
  });
});

describe("§12 session expiry mid-fill + replay", () => {
  it("expired session → 401; re-verify → the SAME PUT body replays, then submit stamps verifiedEmail from the live session", async () => {
    const { formId, recipientId, token } = await fixture();
    const s1 = await otpSession(recipientId);
    const { resumeToken, responseId } = await draftFor(token, "203.0.113.62", s1);

    // the session dies mid-fill
    await sql`UPDATE respondent_sessions SET expires_at = now() - interval '1 second'`;
    const body = saveBody({ name: "Anna Client" });
    const dead = await save(resumeToken, body, "203.0.113.62", s1);
    expect(dead.status).toBe(401);
    expect(await dead.json()).toEqual({ code: "respondent_session_expired" });

    // re-verify (new code, new session) and replay the SAME body — nothing lost
    const s2 = await otpSession(recipientId);
    const replay = await save(resumeToken, body, "203.0.113.62", s2);
    expect(replay.status).toBe(200);
    const read = await getDraft(
      new Request(`https://x/api/public/drafts/${resumeToken}`, { headers: { origin: ORIGIN, "x-forwarded-for": "203.0.113.62", ...auth(s2) } }),
      { params: Promise.resolve({ token: resumeToken }) },
    );
    expect(read.status).toBe(200);
    expect((await read.json()).answers).toEqual({ name: "Anna Client" });

    // submit is gated the same way, then writes verifiedEmail/verifiedAt AT submit
    const bare = await submit(resumeToken, { name: "Anna Client" }, "203.0.113.62");
    expect(bare.status).toBe(401);
    expect(await bare.json()).toEqual({ code: "respondent_session_expired" });

    const done = await submit(resumeToken, { name: "Anna Client" }, "203.0.113.62", s2);
    expect(done.status).toBe(201);
    const [row] = await sql`SELECT verified_email, verified_at, submitted_at FROM responses WHERE id = ${responseId}`;
    expect(row.verified_email).toBe("anna@client.com");
    expect(row.verified_at).toEqual(row.submitted_at);
    expect(await recipientStatus(formId)).toBe("submitted");
  });
});

describe("link recipients — no session anywhere", () => {
  it("saves and submits with no header; verifiedEmail stays NULL; the recipient still flips; singleUse burns end-to-end", async () => {
    const { formId, token } = await fixture({ authMode: "link", singleUse: true });
    const { resumeToken, responseId } = await draftFor(token, "203.0.113.63");

    expect((await save(resumeToken, saveBody({ name: "Anna" }), "203.0.113.63")).status).toBe(200);
    expect(await recipientStatus(formId)).toBe("started");

    const done = await submit(resumeToken, { name: "Anna" }, "203.0.113.63");
    expect(done.status).toBe(201);
    const [row] = await sql`SELECT verified_email, verified_at FROM responses WHERE id = ${responseId}`;
    expect(row.verified_email).toBeNull();
    expect(row.verified_at).toBeNull();
    expect(await recipientStatus(formId)).toBe("submitted");

    // burn proof: the singleUse link is now spent
    const g = await getR(token, "203.0.113.63");
    expect(g.status).toBe(410);
    expect(await g.json()).toEqual({ code: "link_used" });
  });
});

describe("recipient expiry", () => {
  it("a draft opened before the invitation expired can no longer be saved or submitted after it", async () => {
    const { recipientId, token } = await fixture({ authMode: "link" });
    const { resumeToken } = await draftFor(token, "203.0.113.64");
    expect((await save(resumeToken, saveBody({ name: "Anna" }), "203.0.113.64")).status).toBe(200);
    await sql`UPDATE recipients SET expires_at = now() - interval '1 minute' WHERE id = ${recipientId}`;
    const saved = await save(resumeToken, saveBody({ name: "Anna B" }), "203.0.113.64");
    expect(saved.status).toBe(410);
    expect(await saved.json()).toEqual({ code: "recipient_expired" });
    const submitted = await submit(resumeToken, { name: "Anna B" }, "203.0.113.64");
    expect(submitted.status).toBe(410);
  });
});

describe("anonymous drafts — untouched", () => {
  it("saves and submits with no header and flips nothing", async () => {
    const { formId } = await fixture(); // the otp recipient exists but is never used
    const d = await createDraft({ formKey: "sesf", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);

    expect((await save(d.resumeToken, saveBody({ name: "Nobody" }), "203.0.113.64")).status).toBe(200);
    const done = await submit(d.resumeToken, { name: "Nobody" }, "203.0.113.64");
    expect(done.status).toBe(201);

    const [row] = await sql`SELECT recipient_id, verified_email, verified_at FROM responses WHERE id = ${d.responseId}`;
    expect(row.recipient_id).toBeNull();
    expect(row.verified_email).toBeNull();
    expect(row.verified_at).toBeNull();
    expect(await recipientStatus(formId)).toBe("created");
  });
});

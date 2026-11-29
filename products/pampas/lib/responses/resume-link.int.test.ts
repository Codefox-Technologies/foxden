import { beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "@/lib/db/client";
import { resetDb } from "@/lib/test/db";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft, createRecipientDraft, loadRecipientByToken, readDraft, saveDraft, sendResumeLink } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { addRecipients, listRecipients } from "@/lib/recipients/service";
import { deriveRecipientToken } from "@/lib/recipients/tokens";
import { requestOtp, verifyOtp } from "@/lib/recipients/otp";
import * as transport from "@/lib/email/transport";
import { clearSentMailbox, sentMailbox } from "@/lib/email/transport";
import { POST as postResumeLink } from "@/app/api/public/drafts/[token]/resume-link/route";

const ORIGIN = process.env.BASE_URL!; // int-setup guarantees a value

/** If this string reaches an email, draft content leaked into the §8 FIXED template. */
const PROBE = "PROBE_ANSWER_zq7";

const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [{ id: "note", key: "note", type: "short_text", label: "Note", pageId: "p1", validation: {} }],
  screens: { thankYou: { title: "Thanks" } },
};

async function draftFixture(): Promise<string> {
  const { formId } = await importDefinition(def as never, { key: "resume", name: "Resume Form", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  const d = await createDraft({ formKey: "resume", hidden: {}, utm: {} });
  if ("error" in d) throw new Error(d.error);
  await saveDraft(d.resumeToken, { answers: { note: PROBE }, currentPageId: "p1", updatedAt: new Date().toISOString() });
  return d.resumeToken;
}

const post = (token: string, body: unknown, ip: string, session?: string) =>
  postResumeLink(
    new Request(`https://x/api/public/drafts/${token}/resume-link`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": ip, ...(session ? { authorization: `Respondent ${session}` } : {}) },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ token }) },
  );

beforeEach(async () => {
  await resetDb();
  clearSentMailbox();
});

describe("POST /drafts/{token}/resume-link", () => {
  it("emails the fixed resume template: form title + /e/ link, and NOTHING from the draft's answers", async () => {
    const token = await draftFixture();
    const res = await post(token, { email: "resume-a@client.com" }, "203.0.113.50");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: true });

    expect(sentMailbox).toHaveLength(1);
    const mail = sentMailbox[0];
    expect(mail.to).toBe("resume-a@client.com");
    expect(mail.emailType).toBe("resume");
    expect(mail.text).toContain(`/e/${token}`);
    expect(mail.text).toContain("Resume Form");
    expect(mail.subject).not.toContain(PROBE);
    expect(mail.text).not.toContain(PROBE);
    expect(mail.html).not.toContain(PROBE);
  });

  it("with no mail service set up, sends nothing and answers 409 mail_off carrying the link, never { sent: true }", async () => {
    const token = await draftFixture();
    const spy = vi.spyOn(transport, "mailConfigured").mockReturnValue(false);
    const res = await post(token, { email: "resume-off@client.com" }, "203.0.113.59").finally(() => spy.mockRestore());
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("mail_off");
    expect(body.resumeUrl).toMatch(new RegExp(`/e/${token}$`));
    expect(sentMailbox).toHaveLength(0);
    const [row] = await sql`SELECT meta FROM responses`;
    expect(row.meta.resumeEmails ?? 0).toBe(0); // nothing went out, so nothing counts toward the cap
  });

  it("caps at 3 per draft lifetime: the 4th answers 429 resume_limit and the durable counter stays at 3", async () => {
    const token = await draftFixture();
    for (let i = 0; i < 3; i++) {
      const res = await post(token, { email: "resume-b@client.com" }, "203.0.113.51");
      expect(res.status).toBe(200);
    }
    const fourth = await post(token, { email: "resume-b@client.com" }, "203.0.113.51");
    expect(fourth.status).toBe(429);
    expect(await fourth.json()).toEqual({ code: "resume_limit" });

    expect(sentMailbox).toHaveLength(3);
    const [row] = await sql`SELECT meta FROM responses`;
    expect(row.meta.resumeEmails).toBe(3);
  });

  it("preserves both answers and resume-email metadata when saveDraft writes after an interleaved sendResumeLink", async () => {
    const token = await draftFixture();
    const [{ id }] = await sql`SELECT id FROM responses`;
    let release!: () => void;
    let locked!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const rowLocked = new Promise<void>((resolve) => { locked = resolve; });
    const lockHeld = sql.begin(async (tx) => {
      await tx`SELECT id FROM responses WHERE id = ${id} FOR UPDATE`;
      locked();
      await gate;
    });
    await rowLocked;

    // Both functions read the old meta while their writes wait behind the lock. Queue the
    // resumeEmails patch first, then the answers write: a stale whole-meta answers update
    // would erase the counter after the lock is released.
    const sent = sendResumeLink(token, "resume-race@client.com", "203.0.113.55");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const saved = saveDraft(token, { answers: { note: "interleaved answer" }, currentPageId: "p1", updatedAt: new Date().toISOString() });
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    await lockHeld;

    expect(await sent).toEqual({ ok: true });
    expect(await saved).not.toHaveProperty("error");
    const [row] = await sql`SELECT meta FROM responses WHERE id = ${id}`;
    expect(row.meta).toMatchObject({ resumeEmails: 1, draftAnswers: { note: "interleaved answer" } });
  });

  it("refuses disposable domains (422 email_disposable) and malformed addresses (422 email_invalid) without sending", async () => {
    const token = await draftFixture();

    const disposable = await post(token, { email: "x@mailinator.com" }, "203.0.113.52");
    expect(disposable.status).toBe(422);
    expect(await disposable.json()).toEqual({ code: "email_disposable" });

    for (const email of ["not-an-email", "a b@client.com", undefined]) {
      const res = await post(token, { email }, "203.0.113.52");
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ code: "email_invalid" });
    }
    expect(sentMailbox).toHaveLength(0);
  });

  it("answers 409 already_submitted for a submitted draft and 404 draft_not_found for an unknown token", async () => {
    const token = await draftFixture();
    const sub = await submitDraft(token, { answers: { note: "done" } } as never, { nowDate: "2026-08-23" });
    if (!sub.ok) throw new Error(sub.code);

    const submitted = await post(token, { email: "resume-d@client.com" }, "203.0.113.53");
    expect(submitted.status).toBe(409);
    expect(await submitted.json()).toEqual({ code: "already_submitted" });

    const unknown = await post("not-a-token", { email: "resume-e@client.com" }, "203.0.113.53");
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ code: "draft_not_found" });
  });

  it("otp recipient draft: no session answers 401 respondent_session_expired and sends nothing; the live session sends the resume mail", async () => {
    const { formId } = await importDefinition(def as never, { key: "resume", name: "Resume Form", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await addRecipients(formId, { type: "user", id: "usr_test" }, [{ email: "otp@client.com" }], { authMode: "otp", singleUse: false });
    const [row] = await listRecipients(formId);
    const loaded = await loadRecipientByToken(deriveRecipientToken(row.id));
    if (!loaded) throw new Error("recipient not found");
    const d = await createRecipientDraft(loaded.recipient, loaded.form, { hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);

    const bare = await post(d.resumeToken, { email: "resume-f@client.com" }, "203.0.113.54");
    expect(bare.status).toBe(401);
    expect(await bare.json()).toEqual({ code: "respondent_session_expired" });
    expect(sentMailbox).toHaveLength(0);

    const r = await requestOtp(row.id);
    if (!r.ok) throw new Error(r.code);
    const code = /\b(\d{6})\b/.exec(sentMailbox[sentMailbox.length - 1].text)?.[1];
    if (!code) throw new Error("no 6-digit code in the otp email");
    const v = await verifyOtp(row.id, code);
    if (!v.ok) throw new Error(v.code);
    clearSentMailbox();

    const withSession = await post(d.resumeToken, { email: "resume-f@client.com" }, "203.0.113.54", v.session);
    expect(withSession.status).toBe(200);
    expect(await withSession.json()).toEqual({ sent: true });
    expect(sentMailbox).toHaveLength(1);
    expect(sentMailbox[0].emailType).toBe("resume");
    expect(sentMailbox[0].to).toBe("resume-f@client.com");
  });

  it("a recipient's draft hands back its hidden values, and a draft on a withdrawn version is replaced, not handed back forever", async () => {
    const hdef = { ...def, hiddenFields: ["plan"] };
    const { formId } = await importDefinition(hdef as never, { key: "resume", name: "Resume Form", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await addRecipients(formId, { type: "user", id: "usr_test" }, [{ email: "hid@client.com" }], { authMode: "link", singleUse: false, prefill: { plan: "pro" } });
    const [row] = await listRecipients(formId);
    const loaded = await loadRecipientByToken(deriveRecipientToken(row.id));
    if (!loaded) throw new Error("recipient not found");
    const first = await createRecipientDraft(loaded.recipient, loaded.form, { hidden: {}, utm: {} });
    if ("error" in first) throw new Error(first.error);
    expect(first.hidden).toEqual({ plan: "pro" });
    const read = await readDraft(first.resumeToken);
    expect(read).toMatchObject({ status: "draft", hidden: { plan: "pro" } });

    // v2 goes live and v1, the draft's version, is withdrawn
    await publishForm(formId, { type: "system" });
    await sql`UPDATE form_versions SET withdrawn_at = now() WHERE form_id = ${formId} AND number = 1`;
    const again = await createRecipientDraft(loaded.recipient, loaded.form, { hidden: {}, utm: {} });
    if ("error" in again) throw new Error(again.error);
    expect(again.existing).toBe(false);
    expect(again.versionNumber).toBe(2);
    expect(again.resumeToken).not.toBe(first.resumeToken);
    expect(again.hidden).toEqual({ plan: "pro" });
  });
});

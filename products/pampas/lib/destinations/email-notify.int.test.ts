import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "@/lib/test/db";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { db, sql } from "@/lib/db/client";
import { destinations } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { leaseJobs } from "@/lib/jobs/service";
import { processBatch } from "@/lib/jobs/worker";
import { registerAllHandlers } from "@/lib/jobs/register";
import * as transport from "@/lib/email/transport";
import { putObject } from "@/lib/storage";
import { sentMailbox, clearSentMailbox } from "@/lib/email/transport";
import contact from "../../templates/contact.json";

// registerAllHandlers() (the real worker-boot wiring, not an ad-hoc handler
// registration) so this test exercises the actual registration point —
// registerHandler's registry is a Map keyed by job kind, so re-registering on
// every beforeEach is naturally idempotent.
describe("email_notify delivery", () => {
  beforeEach(async () => {
    await resetDb();
    clearSentMailbox();
    registerAllHandlers();
  });

  it("submit enqueues one delivery per enabled destination; the worker sends the email and marks delivered", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await db.insert(destinations).values({ id: newId("dst"), formId, type: "email_notify", config: { type: "email_notify", to: ["hello@codefox.ai"], subject: "@{field.name}" } });
    await db.insert(destinations).values({ id: newId("dst"), formId, type: "email_notify", config: { type: "email_notify", to: ["x@y.z"] }, enabled: false });
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`; // stay clear of the fill_time spam signal
    const r = await submitDraft(d.resumeToken, { answers: { name: "Ada", email: "ada@example.com", reason: "build" } }, { nowDate: "2026-08-20" });
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error(r.code);
    expect((await sql`SELECT count(*)::int AS n FROM deliveries`)[0].n).toBe(1);
    expect((await sql`SELECT count(*)::int AS n FROM job_outbox WHERE kind = 'delivery.run'`)[0].n).toBe(1);

    const jobs = await leaseJobs(db, "test", 10);
    await processBatch(db, jobs);

    expect(sentMailbox).toHaveLength(1);
    expect(sentMailbox[0].subject).toBe("[Contact] Ada");
    expect(sentMailbox[0].to).toBe("hello@codefox.ai");
    const deepLink = `${process.env.BASE_URL}/forms/${formId}/responses/${r.responseId}`;
    expect(sentMailbox[0].html).toContain(deepLink);
    expect(sentMailbox[0].text).toContain(deepLink);
    expect((await sql`SELECT status, attempts FROM deliveries`)[0]).toMatchObject({ status: "delivered", attempts: 1 });
    expect((await sql`SELECT count(*)::int AS n FROM delivery_attempts`)[0].n).toBe(1);
    const [attempt] = await sql`SELECT status_code, error FROM delivery_attempts`;
    expect(attempt).toMatchObject({ status_code: 250, error: null });
    const [job] = await sql`SELECT status FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(job.status).toBe("done");
  });

  it("a failing send leaves the delivery failed with an attempt row and reschedules the job (not dead)", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await db.insert(destinations).values({ id: newId("dst"), formId, type: "email_notify", config: { type: "email_notify", to: ["hello@codefox.ai"] } });
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`; // stay clear of the fill_time spam signal
    const r = await submitDraft(d.resumeToken, { answers: { name: "Ada", email: "ada@example.com", reason: "build" } }, { nowDate: "2026-08-20" });
    expect(r.ok).toBe(true);

    // Force the transport itself to fail — proves runDelivery's error path
    // independent of which EMAIL_BACKEND is configured.
    const spy = vi.spyOn(transport, "sendMail").mockRejectedValueOnce(new Error("smtp relay refused connection"));
    const jobs = await leaseJobs(db, "test", 10);
    await processBatch(db, jobs);
    spy.mockRestore();

    expect(sentMailbox).toHaveLength(0);
    const [delivery] = await sql`SELECT status, attempts, last_error FROM deliveries`;
    expect(delivery.status).toBe("failed");
    expect(delivery.attempts).toBe(1);
    expect(delivery.last_error).toContain("smtp relay refused connection");
    const attempts = await sql`SELECT status_code, error FROM delivery_attempts`;
    expect(attempts).toHaveLength(1);
    expect(attempts[0].status_code).toBeNull();
    expect(attempts[0].error).toContain("smtp relay refused connection");
    const [destRow] = await sql`SELECT consecutive_failures FROM destinations`;
    expect(destRow.consecutive_failures).toBe(1);

    // Corsac's failJob: attempts (1) < maxAttempts (8) → 'failed' and
    // rescheduled ~2^1 minutes out, not 'dead'.
    const [job] = await sql`SELECT status, attempts, max_attempts, run_at, last_error FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(job.status).toBe("failed");
    expect(job.attempts).toBe(1);
    expect(job.max_attempts).toBe(8);
    expect(job.last_error).toContain("smtp relay refused connection");
    expect(new Date(job.run_at).getTime()).toBeGreaterThan(Date.now());
  });

  it("with no mail service set up, nothing is sent and the delivery is cancelled with the reason, never a 250", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await db.insert(destinations).values({ id: newId("dst"), formId, type: "email_notify", config: { type: "email_notify", to: ["hello@codefox.ai"] } });
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`; // stay clear of the fill_time spam signal
    const r = await submitDraft(d.resumeToken, { answers: { name: "Ada", email: "ada@example.com", reason: "build" } }, { nowDate: "2026-08-20" });
    expect(r.ok).toBe(true);

    const spy = vi.spyOn(transport, "mailConfigured").mockReturnValue(false);
    const jobs = await leaseJobs(db, "test", 10);
    await processBatch(db, jobs);
    spy.mockRestore();

    expect(sentMailbox).toHaveLength(0);
    const [delivery] = await sql`SELECT status, attempts, last_status_code, last_error FROM deliveries`;
    expect(delivery).toMatchObject({ status: "cancelled", attempts: 1, last_status_code: null, last_error: transport.MAIL_OFF });
    const [attempt] = await sql`SELECT status_code, error FROM delivery_attempts`;
    expect(attempt).toMatchObject({ status_code: null, error: transport.MAIL_OFF });
    const [job] = await sql`SELECT status FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(job.status).toBe("done"); // terminal: no retry could send it
  });

  it("fans out to every recipient in a single message, not a per-recipient loop", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await db.insert(destinations).values({ id: newId("dst"), formId, type: "email_notify", config: { type: "email_notify", to: ["a@x.y", "b@x.y"] } });
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`; // stay clear of the fill_time spam signal
    const r = await submitDraft(d.resumeToken, { answers: { name: "Ada", email: "ada@example.com", reason: "build" } }, { nowDate: "2026-08-20" });
    expect(r.ok).toBe(true);

    const jobs = await leaseJobs(db, "test", 10);
    await processBatch(db, jobs);

    // One send addressed to both recipients — not two sends, one per
    // address — so a retry after a partial provider failure can never
    // re-send to whoever already got the first send.
    expect(sentMailbox).toHaveLength(1);
    expect(sentMailbox[0].to).toBe("a@x.y, b@x.y");
    expect((await sql`SELECT status, attempts FROM deliveries`)[0]).toMatchObject({ status: "delivered", attempts: 1 });
    expect((await sql`SELECT count(*)::int AS n FROM delivery_attempts`)[0].n).toBe(1);
  });

  it("a forced failure on a multi-recipient destination leaves attempts=1 with no partial sends recorded", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await db.insert(destinations).values({ id: newId("dst"), formId, type: "email_notify", config: { type: "email_notify", to: ["a@x.y", "b@x.y", "c@x.y"] } });
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`; // stay clear of the fill_time spam signal
    const r = await submitDraft(d.resumeToken, { answers: { name: "Ada", email: "ada@example.com", reason: "build" } }, { nowDate: "2026-08-20" });
    expect(r.ok).toBe(true);

    // If the send were still a per-recipient loop, a failure partway
    // through would leave earlier recipients already sent to (and a
    // retry would resend to them). One sendMail call means the whole
    // attempt either sends to everyone or to no one.
    const spy = vi.spyOn(transport, "sendMail").mockRejectedValueOnce(new Error("provider rejected the message"));
    const jobs = await leaseJobs(db, "test", 10);
    await processBatch(db, jobs);

    // mockRestore() clears recorded calls, so assert the call count before
    // restoring the real implementation.
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();

    expect(sentMailbox).toHaveLength(0);
    const [delivery] = await sql`SELECT status, attempts FROM deliveries`;
    expect(delivery.status).toBe("failed");
    expect(delivery.attempts).toBe(1);
    expect((await sql`SELECT count(*)::int AS n FROM delivery_attempts`)[0].n).toBe(1);
  });
});

// §8: attachments while the running total of servable files stays <= 10 MB;
// beyond the budget a signed 7-day link rides in the body; expired files are
// named "(expired)" with neither bytes nor link.
describe("email_notify file handling", () => {
  const filesDef = {
    schemaVersion: 1,
    pages: [{ id: "p1" }],
    fields: [
      { id: "att", key: "att", type: "file_upload", label: "Attachments", pageId: "p1", validation: {} },
      { id: "note", key: "note", type: "short_text", label: "Note", pageId: "p1", validation: {} },
    ],
    screens: { thankYou: { title: "Thanks" } },
  };

  beforeEach(async () => {
    await resetDb();
    clearSentMailbox();
    registerAllHandlers();
  });

  let seq = 0;
  async function draftWithDestination() {
    const { formId } = await importDefinition(filesDef as never, { key: "fmail", name: "File Mail", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await db.insert(destinations).values({ id: newId("dst"), formId, type: "email_notify", config: { type: "email_notify", to: ["ops@example.com"] } });
    const d = await createDraft({ formKey: "fmail", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`;
    return d;
  }
  async function addFile(responseId: string, name: string, size: number): Promise<{ id: string; key: string }> {
    const id = `fil_mail${String(seq++).padStart(11, "0")}`;
    const key = `files/${responseId}/${id}`;
    await sql`INSERT INTO files (id, response_id, field_id, storage_key, name, size, declared_mime)
              VALUES (${id}, ${responseId}, 'att', ${key}, ${name}, ${size}, 'text/plain')`;
    await putObject(key, Buffer.from("abc"));
    return { id, key };
  }
  async function submitAndDeliver(d: { resumeToken: string }, fileIds: string[], between?: () => Promise<void>) {
    const r = await submitDraft(d.resumeToken, { answers: { att: fileIds, note: "hello" } } as never, { nowDate: "2026-08-20" });
    expect(r.ok).toBe(true);
    if (between) await between();
    const jobs = await leaseJobs(db, "test", 10);
    await processBatch(db, jobs);
  }

  it("attaches a small clean file: one attachmentKey named after the file, resolved to bytes, no body link", async () => {
    const d = await draftWithDestination();
    const f = await addFile(d.responseId, "brief.pdf", 3);
    await submitAndDeliver(d, [f.id]);

    expect(sentMailbox).toHaveLength(1);
    const mail = sentMailbox[0];
    expect(mail.attachmentKeys).toEqual([{ filename: "brief.pdf", fileKey: f.key }]);
    expect(mail.attachments).toHaveLength(1);
    expect(mail.attachments![0].filename).toBe("brief.pdf");
    expect(mail.attachments![0].content.toString("utf8")).toBe("abc");
    expect(mail.text).not.toContain("/api/public/files/");
    expect(mail.html).not.toContain("/api/public/files/");
  });

  it("a file over the 10 MB budget is not attached — the body carries a signed link instead", async () => {
    const d = await draftWithDestination();
    const f = await addFile(d.responseId, "huge.mov", 11 * 1024 * 1024); // size-faked row; bytes never load
    await submitAndDeliver(d, [f.id]);

    expect(sentMailbox).toHaveLength(1);
    const mail = sentMailbox[0];
    expect(mail.attachmentKeys ?? []).toHaveLength(0);
    expect(mail.attachments ?? []).toHaveLength(0);
    const link = new RegExp(`https?://[^\\s"]+/api/public/files/${f.id}\\?exp=\\d+&sig=`);
    expect(mail.text).toMatch(link);
    expect(mail.html).toMatch(new RegExp(`href="https?://[^"]+/api/public/files/${f.id}\\?exp=\\d+&amp;sig=`));
  });

  it("an expired file is a '(expired)' body line — no attachment, no link", async () => {
    const d = await draftWithDestination();
    const f = await addFile(d.responseId, "old.txt", 3);
    // expire after submit (submit stamps retentionAt on referenced files)
    await submitAndDeliver(d, [f.id], async () => {
      await sql`UPDATE files SET retention_at = now() - interval '1 day' WHERE id = ${f.id}`;
    });

    expect(sentMailbox).toHaveLength(1);
    const mail = sentMailbox[0];
    expect(mail.attachmentKeys ?? []).toHaveLength(0);
    expect(mail.text).toContain("old.txt (expired)");
    expect(mail.html).toContain("old.txt (expired)");
    expect(mail.text).not.toContain("/api/public/files/");
    expect(mail.html).not.toContain("/api/public/files/");
  });
});

// §8: Reply-To is a validated bare addr-spec from the configured field's
// answer — never a display name, never an unvalidated string.
describe("email_notify reply-to", () => {
  beforeEach(async () => {
    await resetDb();
    clearSentMailbox();
    registerAllHandlers();
  });

  async function submitWithDestination(config: Record<string, unknown>, answers: Record<string, unknown>) {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await db.insert(destinations).values({ id: newId("dst"), formId, type: "email_notify", config: { type: "email_notify", to: ["hello@codefox.ai"], ...config } as never });
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`; // stay clear of the fill_time spam signal
    const r = await submitDraft(d.resumeToken, { answers } as never, { nowDate: "2026-08-20" });
    if (!r.ok) throw new Error(r.code);
    const jobs = await leaseJobs(db, "test", 10);
    await processBatch(db, jobs);
  }

  it("replyToFieldId pointing at an email answer sets Reply-To to that address", async () => {
    await submitWithDestination({ replyToFieldId: "email" }, { name: "Ada", email: "ada@example.com", reason: "build" });
    expect(sentMailbox).toHaveLength(1);
    expect(sentMailbox[0].replyTo).toBe("ada@example.com");
  });

  it("a display-name answer is never a Reply-To (bare addr-spec only)", async () => {
    await submitWithDestination({ replyToFieldId: "name" }, { name: "Ada <ada@x.com>", email: "ada@example.com", reason: "build" });
    expect(sentMailbox).toHaveLength(1);
    expect(sentMailbox[0].replyTo).toBeUndefined();
  });
});

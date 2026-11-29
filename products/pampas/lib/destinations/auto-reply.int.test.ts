import { beforeEach, describe, expect, it, vi } from "vitest";

// §8's unverified arm needs a CONFIGURED captcha provider (formHasCaptcha).
// env() memoises process.env at its first call — which happens at import time
// (db/client builds the pool during import) — so the stamps ride vi.hoisted,
// in their own file so the rest of the int suite keeps the suite's
// provider-less default env (vitest isolates modules per test file).
vi.hoisted(() => {
  process.env.CAPTCHA_PROVIDER = "turnstile";
  process.env.CAPTCHA_SITE_KEY = "site-key";
  process.env.CAPTCHA_SECRET = "shh-secret";
});
import { eq } from "drizzle-orm";
import { resetDb } from "@/lib/test/db";
import { db, sql } from "@/lib/db/client";
import { destinations, forms, recipients } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft, createRecipientDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { deriveRightsToken, rightsUrlFor } from "@/lib/responses/tokens";
import { addRecipients } from "@/lib/recipients/service";
import { requestOtp, verifyOtp } from "@/lib/recipients/otp";
import { loadRespondentSession } from "@/lib/recipients/session";
import { leaseJobs } from "@/lib/jobs/service";
import { processBatch } from "@/lib/jobs/worker";
import { registerAllHandlers } from "@/lib/jobs/register";
import * as transport from "@/lib/email/transport";
import { clearSentMailbox, sentMailbox } from "@/lib/email/transport";
import { replayDelivery } from "./service";

const ACTOR = { type: "user", id: "usr_test" } as const;

// email is OPTIONAL so the no-address case can leave it empty.
const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "name", key: "name", type: "short_text", label: "Name", pageId: "p1", required: true, validation: {} },
    { id: "email", key: "email", type: "email", label: "Email", pageId: "p1", validation: {} },
  ],
  hiddenFields: [],
  screens: { thankYou: { title: "Thanks" } },
  settings: {},
};

/**
 * captcha: true stamps `on_signal` mode — with the hoisted provider that is
 * an EFFECTIVE captcha for §8's auto-reply gate, while a clean (backdated,
 * honeypot-free) submit never has to present a token.
 */
async function formFixture(opts: { captcha?: boolean } = {}): Promise<string> {
  const { formId } = await importDefinition(def as never, { key: "arform", name: "Reply Form", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  if (opts.captcha !== false) {
    await sql`UPDATE forms SET settings = jsonb_set(settings, '{antiSpam}', '{"captcha":"on_signal"}') WHERE id = ${formId}`;
  }
  return formId;
}

async function seedAutoReply(formId: string, cfg: { includeAnswers: boolean; includeRightsLink: boolean }): Promise<void> {
  await db.insert(destinations).values({
    id: newId("dst"),
    formId,
    type: "auto_reply",
    config: { type: "auto_reply", emailFieldId: "email", ...cfg },
  });
}

/** Anonymous draft + submit; backdates startedAt clear of the fill_time spam signal. */
async function submitAnon(answers: Record<string, unknown>): Promise<string> {
  const d = await createDraft({ formKey: "arform", hidden: {}, utm: {} });
  if ("error" in d) throw new Error(d.error);
  await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`;
  const r = await submitDraft(d.resumeToken, { answers } as never, { nowDate: "2026-08-23" });
  if (!r.ok) throw new Error(r.code);
  return d.responseId;
}

async function runDeliveryJobs(): Promise<void> {
  await processBatch(db, await leaseJobs(db, "test", 10));
}

/** OTP recipient → verified session → recipient draft + submit; the response carries verifiedEmail. */
async function verifiedFixture(): Promise<{ formId: string; responseId: string }> {
  const formId = await formFixture({ captcha: false }); // the verified arm needs NO captcha (§8)
  await seedAutoReply(formId, { includeAnswers: true, includeRightsLink: true });
  await addRecipients(formId, ACTOR, [{ email: "anna@client.com" }], { authMode: "otp", singleUse: false });
  const [recipient] = await db.select().from(recipients).where(eq(recipients.formId, formId));
  const rq = await requestOtp(recipient.id);
  if (!rq.ok) throw new Error(rq.code);
  const code = /\b(\d{6})\b/.exec(sentMailbox[sentMailbox.length - 1].text)?.[1];
  if (!code) throw new Error("no 6-digit code in the last email");
  const v = await verifyOtp(recipient.id, code);
  if (!v.ok) throw new Error(v.code);
  const session = await loadRespondentSession(v.session);
  const [form] = await db.select().from(forms).where(eq(forms.id, formId));
  const dr = await createRecipientDraft(recipient, form, { hidden: {}, utm: {} });
  if ("error" in dr) throw new Error(dr.error);
  await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${dr.responseId}`;
  // the ANSWER address deliberately differs from the verified one
  const sub = await submitDraft(dr.resumeToken, { answers: { name: "Anna", email: "other@else.com" } } as never, { nowDate: "2026-08-23" }, session);
  if (!sub.ok) throw new Error(sub.code);
  // fail fast if the fixture ever stops stamping verifiedEmail — the assertions below would go vacuous
  const [row] = await sql`SELECT verified_email FROM responses WHERE id = ${dr.responseId}`;
  if (row.verified_email !== "anna@client.com") throw new Error("fixture rot: verifiedEmail not stamped");
  clearSentMailbox(); // drop the OTP email — every assertion below counts auto-reply sends only
  return { formId, responseId: dr.responseId };
}

describe("auto_reply delivery", () => {
  beforeEach(async () => {
    await resetDb();
    clearSentMailbox();
    registerAllHandlers();
  });

  it("with no mail service set up, nothing is sent and the delivery is cancelled with the reason, never a 250", async () => {
    await verifiedFixture();
    const spy = vi.spyOn(transport, "mailConfigured").mockReturnValue(false);
    await runDeliveryJobs().finally(() => spy.mockRestore());

    expect(sentMailbox).toHaveLength(0);
    expect((await sql`SELECT status, attempts, last_status_code, last_error FROM deliveries`)[0])
      .toMatchObject({ status: "cancelled", attempts: 1, last_status_code: null, last_error: transport.MAIL_OFF });
    const [attempt] = await sql`SELECT status_code, error FROM delivery_attempts`;
    expect(attempt).toMatchObject({ status_code: null, error: transport.MAIL_OFF });
    const [job] = await sql`SELECT status FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(job.status).toBe("done");
  });

  it("OTP-verified: ONE mail to the verified address (never the answer address) with quoted answers and a rights link; html has no anchors", async () => {
    const { responseId } = await verifiedFixture();
    await runDeliveryJobs();

    expect(sentMailbox).toHaveLength(1);
    const mail = sentMailbox[0];
    expect(mail.to).toBe("anna@client.com");
    expect(mail.emailType).toBe("auto_reply");
    expect(mail.subject).toBe("[Reply Form] We received your response");
    expect(mail.text).toContain("> Name: Anna");
    expect(mail.text).toContain(rightsUrlFor(deriveRightsToken(responseId)));
    expect(mail.text).toContain("/rights/");
    expect(mail.html).not.toContain("<a"); // §8: links stay non-clickable

    expect((await sql`SELECT status, attempts, last_status_code FROM deliveries`)[0]).toMatchObject({ status: "delivered", attempts: 1, last_status_code: 250 });
    const [attempt] = await sql`SELECT status_code, error FROM delivery_attempts`;
    expect(attempt).toMatchObject({ status_code: 250, error: null });
    const [job] = await sql`SELECT status FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(job.status).toBe("done");
  });

  it("unverified on a captcha'd form: mail to the answer address, neither quotes nor rights link; the send counts against outbound_email_counters", async () => {
    const formId = await formFixture();
    await seedAutoReply(formId, { includeAnswers: false, includeRightsLink: false });
    await submitAnon({ name: "Ada", email: "ada@client.example" });
    await runDeliveryJobs();

    expect(sentMailbox).toHaveLength(1);
    const mail = sentMailbox[0];
    expect(mail.to).toBe("ada@client.example");
    expect(mail.text).not.toContain("> ");
    expect(mail.text).not.toContain("/rights/");
    expect(mail.html).not.toContain("<a");
    expect((await sql`SELECT status FROM deliveries`)[0].status).toBe("delivered");
    const day = new Date().toISOString().slice(0, 10);
    expect((await sql`SELECT count FROM outbound_email_counters WHERE day = ${day}`)[0].count).toBe(1);
  });

  it("a second submit from the same address within the hour: terminal auto_reply_limited — ONE mail total, job done", async () => {
    const formId = await formFixture();
    await seedAutoReply(formId, { includeAnswers: false, includeRightsLink: false });
    await submitAnon({ name: "Ada", email: "repeat@client.example" });
    await runDeliveryJobs();
    await submitAnon({ name: "Ada again", email: "repeat@client.example" });
    await runDeliveryJobs();

    expect(sentMailbox).toHaveLength(1); // ruling 16: at most one per address per form per hour
    const rows = await sql`SELECT status, last_error FROM deliveries ORDER BY created_at`;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ status: "delivered", last_error: null });
    expect(rows[1]).toMatchObject({ status: "failed", last_error: "auto_reply_limited" });
    const attempts = await sql`SELECT status_code, error FROM delivery_attempts ORDER BY at`;
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toMatchObject({ status_code: null, error: "auto_reply_limited" });
    // terminal — NO throw: both jobs completed, nothing retries
    const jobs = await sql`SELECT status FROM job_outbox WHERE kind = 'delivery.run' ORDER BY created_at`;
    expect(jobs.map((j) => j.status)).toEqual(["done", "done"]);
  });

  it("no email answer: terminal auto_reply_no_address, no mail", async () => {
    const formId = await formFixture();
    await seedAutoReply(formId, { includeAnswers: true, includeRightsLink: true });
    await submitAnon({ name: "Ada" });
    await runDeliveryJobs();

    expect(sentMailbox).toHaveLength(0);
    expect((await sql`SELECT status, last_error FROM deliveries`)[0]).toMatchObject({ status: "failed", last_error: "auto_reply_no_address" });
    const [attempt] = await sql`SELECT status_code, error FROM delivery_attempts`;
    expect(attempt).toMatchObject({ status_code: null, error: "auto_reply_no_address" });
    const [job] = await sql`SELECT status FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(job.status).toBe("done");
  });

  it("daily ceiling at 0: email_limited THROWS — delivery failed, job failed and rescheduled (retrying)", async () => {
    await sql`INSERT INTO instance_settings (id, email_daily_ceiling) VALUES ('default', 0)
              ON CONFLICT (id) DO UPDATE SET email_daily_ceiling = 0`;
    try {
      const formId = await formFixture();
      await seedAutoReply(formId, { includeAnswers: false, includeRightsLink: false });
      await submitAnon({ name: "Ada", email: "ceiling@client.example" });
      await runDeliveryJobs();

      expect(sentMailbox).toHaveLength(0);
      expect((await sql`SELECT status, last_error FROM deliveries`)[0]).toMatchObject({ status: "failed", last_error: "email_limited" });
      const [job] = await sql`SELECT status, attempts, run_at FROM job_outbox WHERE kind = 'delivery.run'`;
      expect(job.status).toBe("failed");
      expect(job.attempts).toBe(1);
      expect(new Date(job.run_at).getTime()).toBeGreaterThan(Date.now());
    } finally {
      await sql`UPDATE instance_settings SET email_daily_ceiling = 2000 WHERE id = 'default'`;
    }
  });

  it("a ceiling refusal refunds the hourly token: once the ceiling lifts, the backoff retry SENDS", async () => {
    await sql`INSERT INTO instance_settings (id, email_daily_ceiling) VALUES ('default', 0)
              ON CONFLICT (id) DO UPDATE SET email_daily_ceiling = 0`;
    try {
      const formId = await formFixture();
      await seedAutoReply(formId, { includeAnswers: false, includeRightsLink: false });
      await submitAnon({ name: "Ada", email: "lifted@client.example" });
      await runDeliveryJobs();
      expect(sentMailbox).toHaveLength(0);
      expect((await sql`SELECT status, last_error FROM deliveries`)[0]).toMatchObject({ status: "failed", last_error: "email_limited" });

      // Ruling: §8's per-address hour counts SENDS, not attempts — the refused
      // attempt gave its token back, so the retry after the ceiling lifts sends.
      await sql`UPDATE instance_settings SET email_daily_ceiling = 2000 WHERE id = 'default'`;
      await sql`UPDATE job_outbox SET run_at = now() - interval '1 second' WHERE kind = 'delivery.run'`;
      await runDeliveryJobs();

      expect(sentMailbox).toHaveLength(1);
      expect(sentMailbox[0].to).toBe("lifted@client.example");
      expect((await sql`SELECT status, attempts, last_error FROM deliveries`)[0]).toMatchObject({ status: "delivered", attempts: 2, last_error: null });
      const [job] = await sql`SELECT status FROM job_outbox WHERE kind = 'delivery.run'`;
      expect(job.status).toBe("done");
    } finally {
      await sql`UPDATE instance_settings SET email_daily_ceiling = 2000 WHERE id = 'default'`;
    }
  });

  it("captcha-off form + unverified: the §8 gate sends nothing, but leaves a cancelled delivery saying why, which replay refuses", async () => {
    const formId = await formFixture({ captcha: false });
    await seedAutoReply(formId, { includeAnswers: false, includeRightsLink: false });
    await submitAnon({ name: "Ada", email: "gate@client.example" });

    const rows = await sql`SELECT id, status, last_error FROM deliveries`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "cancelled", last_error: "auto_reply_unavailable" });
    const [attempt] = await sql`SELECT status_code, error FROM delivery_attempts WHERE delivery_id = ${rows[0].id}`;
    expect(attempt).toMatchObject({ status_code: null, error: "auto_reply_unavailable" });
    expect((await sql`SELECT count(*)::int AS n FROM job_outbox WHERE kind = 'delivery.run'`)[0].n).toBe(0);
    await runDeliveryJobs();
    expect(sentMailbox).toHaveLength(0);

    // A replay would skip the gate and send the very mail it held back.
    expect(await replayDelivery(ACTOR, formId, rows[0].id)).toEqual({ error: "not_replayable" });
    expect((await sql`SELECT count(*)::int AS n FROM deliveries`)[0].n).toBe(1);
  });

  it("a test-mode answer sends no auto-reply, says why, and replay refuses it; the owner's notification still goes", async () => {
    const formId = await formFixture();
    await seedAutoReply(formId, { includeAnswers: false, includeRightsLink: false });
    await db.insert(destinations).values({ id: newId("dst"), formId, type: "email_notify", config: { type: "email_notify", to: ["owner@client.example"] } });
    await sql`UPDATE forms SET test_mode = true WHERE id = ${formId}`;
    await submitAnon({ name: "Ada", email: "tester@client.example" });

    const rows = await sql`SELECT d.id, d.status, d.last_error, t.type FROM deliveries d JOIN destinations t ON t.id = d.destination_id ORDER BY t.type`;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ type: "auto_reply", status: "cancelled", last_error: "test_mode" });
    expect(rows[1]).toMatchObject({ type: "email_notify", last_error: null });
    expect(rows[1].status).not.toBe("cancelled");
    expect(await replayDelivery(ACTOR, formId, rows[0].id)).toEqual({ error: "not_replayable" });
  });
});

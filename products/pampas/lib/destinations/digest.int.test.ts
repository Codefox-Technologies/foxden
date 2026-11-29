import type { Role } from "@codefox/shared/access";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { resetDb } from "@/lib/test/db";
import { db, sql } from "@/lib/db/client";
import { env } from "@/lib/config/env";
import { auditEvents, deliveries, destinations, jobOutbox, users } from "@/lib/db/schema";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import * as transport from "@/lib/email/transport";
import { clearSentMailbox, sentMailbox } from "@/lib/email/transport";
import { newId } from "@/lib/ids";
import { enqueueDigestsOnBoot, runDigestSweep } from "./digest";
import contact from "../../templates/contact.json";

const NOW = new Date("2026-08-24T12:00:00.000Z");
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** A timestamp `ms` before the fixture clock. */
const ago = (ms: number) => new Date(NOW.getTime() - ms);

let seq = 0;

async function makeForm(): Promise<string> {
  const { formId } = await importDefinition(contact, { key: `dig${seq++}`, name: "Contact", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  return formId;
}

async function makeDest(
  formId: string,
  frequency: "immediate" | "hourly" | "daily",
  over: Partial<typeof destinations.$inferInsert> = {},
): Promise<string> {
  const id = newId("dst");
  await db.insert(destinations).values({
    id,
    formId,
    type: "email_notify",
    config: { type: "email_notify", to: ["ops@example.com"] },
    frequency,
    ...over,
  });
  return id;
}

/** Draft + submit one response; returns its id. */
async function submitOne(formId: string): Promise<string> {
  const [{ key }] = await sql`SELECT key FROM forms WHERE id = ${formId}`;
  const d = await createDraft({ formKey: key as string, hidden: {}, utm: {} });
  if ("error" in d) throw new Error(d.error);
  await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`; // stay clear of the fill_time spam signal
  const r = await submitDraft(d.resumeToken, { answers: { name: "Ada", email: "ada@example.com", reason: "build" } }, { nowDate: "2026-08-24" });
  if (!r.ok) throw new Error(r.code);
  return r.responseId;
}

async function makeAdmin(email: string, role: Role = "admin"): Promise<void> {
  await db.insert(users).values({ id: newId("usr"), email, name: email, passwordHash: "x", role });
}

const deepLink = (formId: string, responseId: string) => `${env().BASE_URL}/forms/${formId}/responses/${responseId}`;

const ownerAudits = () => db.select().from(auditEvents).where(eq(auditEvents.action, "system.owner_digest"));
const sweepAudits = () => db.select().from(auditEvents).where(eq(auditEvents.action, "system.digest_sweep"));
const sweepJobs = () => db.select().from(jobOutbox).where(eq(jobOutbox.kind, "digest.sweep"));

beforeEach(async () => {
  await resetDb();
  clearSentMailbox();
});

describe("enqueueDigestsOnBoot", () => {
  it("boot-enqueues once with the daily boot key", async () => {
    await enqueueDigestsOnBoot(db, NOW);
    await enqueueDigestsOnBoot(db, NOW);
    const jobs = await sweepJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ status: "pending", payload: {}, idempotencyKey: "digest.sweep:boot:2026-08-24" });
  });

  it("a boot while the chain awaits a retry or is mid-run adds no second chain", async () => {
    for (const status of ["failed", "running"]) {
      await resetDb();
      await enqueueDigestsOnBoot(db, NOW);
      await db.update(jobOutbox).set({ status });
      await enqueueDigestsOnBoot(db, new Date(NOW.getTime() + DAY_MS));
      expect(await sweepJobs()).toHaveLength(1);
    }
  });
});

describe("runDigestSweep — destination fold", () => {
  it("folds open (pending AND failed) deliveries into ONE digest mail, marks them delivered with 250 attempts, stamps last_digest_at, enqueues the successor", async () => {
    const formId = await makeForm();
    const destId = await makeDest(formId, "hourly");
    const r1 = await submitOne(formId);
    const r2 = await submitOne(formId);
    const r3 = await submitOne(formId);
    await sql`UPDATE deliveries SET status = 'failed' WHERE response_id = ${r2}`;
    // Task 4's enqueue skip: digest-frequency deliveries carry NO delivery.run job.
    expect((await sql`SELECT count(*)::int AS n FROM job_outbox WHERE kind = 'delivery.run'`)[0].n).toBe(0);

    expect(await runDigestSweep("job_dig_1", NOW)).toEqual({ digests: 1, ownerDigests: 0 });

    expect(sentMailbox).toHaveLength(1);
    const mail = sentMailbox[0];
    expect(mail).toMatchObject({ to: "ops@example.com", emailType: "notify_digest", subject: "[Contact] 3 new responses" });
    for (const rid of [r1, r2, r3]) {
      expect(mail.text).toContain(deepLink(formId, rid));
      expect(mail.html).toContain(deepLink(formId, rid));
    }

    const rows = await sql`SELECT status, attempts FROM deliveries`;
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row).toMatchObject({ status: "delivered", attempts: 1 });
    const attempts = await sql`SELECT status_code, error FROM delivery_attempts`;
    expect(attempts).toHaveLength(3);
    for (const a of attempts) expect(a).toMatchObject({ status_code: 250, error: null });

    const [dest] = await db.select().from(destinations).where(eq(destinations.id, destId));
    expect(dest.lastDigestAt?.toISOString()).toBe(NOW.toISOString());

    // Self-rescheduling successor, keyed after this run's job id, +1h.
    const jobs = await sweepJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ status: "pending", idempotencyKey: "digest.sweep:after:job_dig_1" });
    expect(jobs[0].runAt.toISOString()).toBe(new Date(NOW.getTime() + HOUR_MS).toISOString());
  });

  it("with no mail service set up, sends nothing: each open delivery cancels with the reason (never a 250) and the window stamps", async () => {
    const formId = await makeForm();
    const destId = await makeDest(formId, "hourly");
    await submitOne(formId);
    await submitOne(formId);

    const spy = vi.spyOn(transport, "mailConfigured").mockReturnValue(false);
    try {
      expect(await runDigestSweep("job_dig_1", NOW)).toEqual({ digests: 0, ownerDigests: 0 });
    } finally {
      spy.mockRestore();
    }

    expect(sentMailbox).toHaveLength(0);
    const rows = await sql`SELECT status, attempts, last_status_code, last_error FROM deliveries`;
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toMatchObject({ status: "cancelled", attempts: 1, last_status_code: null, last_error: transport.MAIL_OFF });
    const attempts = await sql`SELECT status_code, error FROM delivery_attempts`;
    expect(attempts).toHaveLength(2);
    for (const a of attempts) expect(a).toMatchObject({ status_code: null, error: transport.MAIL_OFF });
    const [dest] = await db.select().from(destinations).where(eq(destinations.id, destId));
    expect(dest.lastDigestAt?.toISOString()).toBe(NOW.toISOString());
  });

  it("respects the hourly window: an immediate re-run sends nothing, the next hour folds the new delivery", async () => {
    const formId = await makeForm();
    await makeDest(formId, "hourly");
    const r1 = await submitOne(formId);
    expect(await runDigestSweep("job_dig_1", NOW)).toEqual({ digests: 1, ownerDigests: 0 });
    expect(sentMailbox).toHaveLength(1);

    const r2 = await submitOne(formId);
    expect(await runDigestSweep("job_dig_2", NOW)).toEqual({ digests: 0, ownerDigests: 0 });
    expect(sentMailbox).toHaveLength(1); // window not elapsed — the new delivery waits
    expect((await sql`SELECT status FROM deliveries WHERE response_id = ${r2}`)[0].status).toBe("pending");

    expect(await runDigestSweep("job_dig_3", new Date(NOW.getTime() + HOUR_MS))).toEqual({ digests: 1, ownerDigests: 0 });
    expect(sentMailbox).toHaveLength(2);
    const mail = sentMailbox[1];
    expect(mail.subject).toBe("[Contact] 1 new response");
    expect(mail.text).toContain(deepLink(formId, r2));
    expect(mail.text).not.toContain(deepLink(formId, r1)); // already folded — never re-listed
  });

  it("a daily destination is untouched by an hourly-window run — it needs its 24 h", async () => {
    const formId = await makeForm();
    const destId = await makeDest(formId, "daily", { lastDigestAt: ago(2 * HOUR_MS) });
    const r1 = await submitOne(formId);

    expect(await runDigestSweep("job_dig_1", NOW)).toEqual({ digests: 0, ownerDigests: 0 });
    expect(sentMailbox).toHaveLength(0);
    expect((await sql`SELECT status FROM deliveries WHERE response_id = ${r1}`)[0].status).toBe("pending");
    const [before] = await db.select().from(destinations).where(eq(destinations.id, destId));
    expect(before.lastDigestAt?.toISOString()).toBe(ago(2 * HOUR_MS).toISOString());

    const later = new Date(NOW.getTime() + DAY_MS);
    expect(await runDigestSweep("job_dig_2", later)).toEqual({ digests: 1, ownerDigests: 0 });
    expect(sentMailbox).toHaveLength(1);
    expect((await sql`SELECT status FROM deliveries WHERE response_id = ${r1}`)[0].status).toBe("delivered");
    const [after] = await db.select().from(destinations).where(eq(destinations.id, destId));
    expect(after.lastDigestAt?.toISOString()).toBe(later.toISOString());
  });

  it("a deleted response's delivery is cancelled, not mailed", async () => {
    const formId = await makeForm();
    await makeDest(formId, "hourly");
    const r1 = await submitOne(formId);
    const r2 = await submitOne(formId);
    await sql`UPDATE responses SET deleted_at = now() WHERE id = ${r2}`;

    expect(await runDigestSweep("job_dig_1", NOW)).toEqual({ digests: 1, ownerDigests: 0 });

    expect(sentMailbox).toHaveLength(1);
    expect(sentMailbox[0].subject).toBe("[Contact] 1 new response");
    expect(sentMailbox[0].text).toContain(deepLink(formId, r1));
    expect(sentMailbox[0].text).not.toContain(r2);
    expect((await sql`SELECT status FROM deliveries WHERE response_id = ${r1}`)[0].status).toBe("delivered");
    expect((await sql`SELECT status, last_error FROM deliveries WHERE response_id = ${r2}`)[0]).toMatchObject({ status: "cancelled", last_error: "response deleted" });
    expect((await sql`SELECT count(*)::int AS n FROM delivery_attempts`)[0].n).toBe(1); // the cancelled one gets no attempt row
  });
});

describe("runDigestSweep — owner daily digest", () => {
  /** A dead delivery (updated an hour ago) + two respondent-deletion audits (two hours ago). */
  async function seedSignals(): Promise<{ formId: string }> {
    const formId = await makeForm();
    const responseId = await submitOne(formId); // destination inserted AFTER — no fold noise
    const destId = await makeDest(formId, "immediate");
    await db.insert(deliveries).values({ id: newId("dlv"), destinationId: destId, event: "response.submitted", responseId, status: "dead", updatedAt: ago(HOUR_MS) });
    for (let i = 0; i < 2; i++) {
      await db.insert(auditEvents).values({ id: newId("aud"), actorType: "respondent", action: "response.delete", targetType: "response", targetId: responseId, at: ago(2 * HOUR_MS) });
    }
    return { formId };
  }

  it("with no mail service set up, sends nothing and writes no gate audit claiming it did", async () => {
    await makeAdmin("admin1@codefox.ai");
    await seedSignals();
    const spy = vi.spyOn(transport, "mailConfigured").mockReturnValue(false);
    try {
      expect(await runDigestSweep("job_dig_1", NOW)).toEqual({ digests: 0, ownerDigests: 0 });
    } finally {
      spy.mockRestore();
    }
    expect(sentMailbox).toHaveLength(0);
    expect(await ownerAudits()).toHaveLength(0);
  });

  it("ANY signal sends one mail to EVERY admin (never members) and writes the gate audit with scalar counts", async () => {
    await makeAdmin("admin1@codefox.ai");
    await makeAdmin("admin2@codefox.ai");
    await makeAdmin("member@codefox.ai", "member");
    await seedSignals();

    expect(await runDigestSweep("job_dig_1", NOW)).toEqual({ digests: 0, ownerDigests: 1 });

    expect(sentMailbox).toHaveLength(2);
    expect(sentMailbox.map((m) => m.to).sort()).toEqual(["admin1@codefox.ai", "admin2@codefox.ai"]);
    for (const mail of sentMailbox) {
      expect(mail.emailType).toBe("owner_digest");
      expect(mail.subject).toBe(`[${env().ORG_NAME}] Pampas daily digest`);
      expect(mail.text).toContain("Contact"); // the dead delivery's form, resolved at read
      expect(mail.text).toContain("2"); // the deletion count
      expect(mail.text).toContain(`${env().BASE_URL}/activity`);
    }

    const audits = await ownerAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0].meta).toEqual({ dead: 1, deletes: 2, softLimits: 0, ceiling: false, quotaPct: null });
    const sweeps = await sweepAudits();
    expect(sweeps).toHaveLength(1);
    expect(sweeps[0].meta).toEqual({ digests: 0, ownerDigests: 1 });
  });

  it("the 24h gate: a same-day re-run sends nothing; a day later with nothing new sends no mail and writes no audit", async () => {
    await makeAdmin("admin@codefox.ai");
    await seedSignals();
    expect(await runDigestSweep("job_dig_1", NOW)).toEqual({ digests: 0, ownerDigests: 1 });
    expect(sentMailbox).toHaveLength(1);

    // Same day (the gate audit is newer than 24h) — no second mail.
    expect(await runDigestSweep("job_dig_2", new Date(NOW.getTime() + HOUR_MS))).toEqual({ digests: 0, ownerDigests: 0 });
    expect(sentMailbox).toHaveLength(1);
    expect(await ownerAudits()).toHaveLength(1);

    // A day later the gate has expired, but every signal is stale — no mail, no audit.
    await sql`UPDATE audit_events SET at = ${NOW.toISOString()}::timestamptz WHERE action = 'system.owner_digest'`;
    expect(await runDigestSweep("job_dig_3", new Date(NOW.getTime() + DAY_MS + HOUR_MS))).toEqual({ digests: 0, ownerDigests: 0 });
    expect(sentMailbox).toHaveLength(1);
    expect(await ownerAudits()).toHaveLength(1);
  });

  it("the upload quota signal fires at >= 80% of the injectable total", async () => {
    await makeAdmin("admin@codefox.ai");
    const formId = await makeForm();
    // An unsubmitted draft holding 85 bytes against a 100-byte instance total → 85%.
    const [{ key }] = await sql`SELECT key FROM forms WHERE id = ${formId}`;
    const d = await createDraft({ formKey: key as string, hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await sql`INSERT INTO files (id, response_id, field_id, storage_key, name, size, declared_mime)
              VALUES (${newId("fil")}, ${d.responseId}, 'att', ${`files/${d.responseId}/quota`}, 'big.bin', 85, 'application/octet-stream')`;

    expect(await runDigestSweep("job_dig_1", NOW, { quotaBytesTotal: 100 })).toEqual({ digests: 0, ownerDigests: 1 });

    expect(sentMailbox).toHaveLength(1);
    expect(sentMailbox[0].text).toContain("85%");
    // Sections render only when non-empty — no dead/deletion/ceiling/soft-limit noise.
    expect(sentMailbox[0].text).not.toContain("Deliveries that stopped");
    expect(sentMailbox[0].text).not.toContain("Respondents deleted");
    const audits = await ownerAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0].meta).toEqual({ dead: 0, deletes: 0, softLimits: 0, ceiling: false, quotaPct: 85 });
  });
});

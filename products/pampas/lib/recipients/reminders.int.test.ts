import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { resetDb } from "@/lib/test/db";
import { db, sql } from "@/lib/db/client";
import { env } from "@/lib/config/env";
import { auditEvents, forms, jobOutbox, recipients } from "@/lib/db/schema";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { clearSentMailbox, sentMailbox } from "@/lib/email/transport";
import { POST as postStop } from "@/app/api/public/recipients/stop/route";
import { addRecipients, deleteRecipient, listRecipients } from "./service";
import { stopToken } from "./tokens";
import { enqueueRemindersOnBoot, runReminderSweep, sendRemindersNow, stopReminders } from "./reminders";

const NOW = new Date("2026-08-23T12:00:00.000Z");
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** A timestamp `ms` before the fixture clock. */
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const ACTOR = { type: "user", id: "usr_test" } as const;

const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [{ id: "note", key: "note", type: "short_text", label: "Note", pageId: "p1", validation: {} }],
  screens: { thankYou: { title: "Thanks" } },
};

let seq = 0;
async function makeForm(
  opts: { publish?: boolean; reminders?: { cadenceDays: number; cap: number } } = {},
): Promise<string> {
  const { formId } = await importDefinition(def as never, { key: `rem${seq++}`, name: "Reminders Form", dev: true });
  if (opts.publish !== false) {
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  }
  if (opts.reminders) {
    const [form] = await db.select({ settings: forms.settings }).from(forms).where(eq(forms.id, formId));
    await db.update(forms).set({ settings: { ...form.settings, reminders: opts.reminders } }).where(eq(forms.id, formId));
  }
  return formId;
}

/** One recipient, invited (status 'sent') 4 days before NOW unless overridden. */
async function makeRecipient(
  formId: string,
  over: Partial<typeof recipients.$inferInsert> = {},
  email = `r${seq++}@client.com`,
): Promise<string> {
  await addRecipients(formId, ACTOR, [{ email }], { authMode: "link", singleUse: false });
  const rows = await listRecipients(formId);
  const id = rows.find((r) => r.email === email)!.id;
  await db.update(recipients).set({ status: "sent", updatedAt: ago(4 * DAY_MS), ...over }).where(eq(recipients.id, id));
  return id;
}

async function row(id: string) {
  const [r] = await db.select().from(recipients).where(eq(recipients.id, id));
  return r;
}

const sweepAudits = () => db.select().from(auditEvents).where(eq(auditEvents.action, "system.reminder_sweep"));
const stopAudits = () => db.select().from(auditEvents).where(eq(auditEvents.action, "recipient.stop_reminders"));
const sweepJobs = () => db.select().from(jobOutbox).where(eq(jobOutbox.kind, "reminder.sweep"));

function stopRequest(token: unknown): Request {
  return new Request("http://localhost:3001/api/public/recipients/stop", {
    method: "POST",
    headers: { "content-type": "application/json", origin: env().FORMS_ORIGIN },
    body: JSON.stringify({ token }),
  });
}

beforeEach(async () => {
  await resetDb();
  clearSentMailbox();
});

describe("enqueueRemindersOnBoot", () => {
  it("boot-enqueues once with the daily boot key", async () => {
    await enqueueRemindersOnBoot(db, NOW);
    await enqueueRemindersOnBoot(db, NOW);
    const jobs = await sweepJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ status: "pending", payload: {}, idempotencyKey: "reminder.sweep:boot:2026-08-23" });
  });

  it("a boot while the chain awaits a retry or is mid-run adds no second chain", async () => {
    for (const status of ["failed", "running"]) {
      await resetDb();
      await enqueueRemindersOnBoot(db, NOW);
      await db.update(jobOutbox).set({ status });
      await enqueueRemindersOnBoot(db, new Date(NOW.getTime() + DAY_MS));
      expect(await sweepJobs()).toHaveLength(1);
    }
  });
});

describe("runReminderSweep", () => {
  it("never reminds a deleted recipient, in the hourly sweep or a manual send", async () => {
    const formId = await makeForm();
    const gone = await makeRecipient(formId, {}, "gone@client.com");
    const kept = await makeRecipient(formId, {}, "kept@client.com");
    await deleteRecipient(formId, ACTOR, gone);

    expect(await runReminderSweep("job_rem_del", NOW)).toEqual({ sent: 1 });
    expect(sentMailbox.map((m) => m.to)).toEqual(["kept@client.com"]);
    expect((await row(gone)).reminderCount).toBe(0);
    expect((await row(kept)).reminderCount).toBe(1);

    clearSentMailbox();
    await db.update(recipients).set({ lastRemindedAt: null }).where(eq(recipients.formId, formId));
    await sendRemindersNow(formId, ACTOR, NOW);
    expect(sentMailbox.map((m) => m.to)).toEqual(["kept@client.com"]);
    expect((await row(gone)).reminderCount).toBe(0);
  });

  it("sends ONE reminder with the /r/ and /stop/ links, bumps the count, leaves updated_at alone", async () => {
    const formId = await makeForm();
    const id = await makeRecipient(formId, {}, "anna@client.com");
    const before = await row(id);

    expect(await runReminderSweep("job_rem_1", NOW)).toEqual({ sent: 1 });

    expect(sentMailbox).toHaveLength(1);
    expect(sentMailbox[0]).toMatchObject({ to: "anna@client.com", emailType: "reminder" });
    expect(sentMailbox[0].text).toContain(`${env().FORMS_ORIGIN}/r/`);
    expect(sentMailbox[0].text).toContain(`${env().FORMS_ORIGIN}/stop/${stopToken(id)}`);

    const after = await row(id);
    expect(after.reminderCount).toBe(1);
    expect(after.lastRemindedAt?.toISOString()).toBe(NOW.toISOString());
    // the recipient retention clock reads updated_at — a reminder must not touch it
    expect(after.updatedAt.toISOString()).toBe(before.updatedAt.toISOString());
  });

  it("respects the cadence window: nothing on an immediate re-run, a second reminder at +cadence", async () => {
    const formId = await makeForm();
    const id = await makeRecipient(formId);
    expect(await runReminderSweep("job_rem_1", NOW)).toEqual({ sent: 1 });

    expect(await runReminderSweep("job_rem_2", NOW)).toEqual({ sent: 0 });
    expect(sentMailbox).toHaveLength(1);

    const later = new Date(NOW.getTime() + 3 * DAY_MS + HOUR_MS);
    expect(await runReminderSweep("job_rem_3", later)).toEqual({ sent: 1 });
    expect(sentMailbox).toHaveLength(2);
    expect((await row(id)).reminderCount).toBe(2);
  });

  it("sends nothing once reminder_count reached the cap", async () => {
    const formId = await makeForm();
    await makeRecipient(formId, { reminderCount: 3 });
    expect(await runReminderSweep("job_rem_1", NOW)).toEqual({ sent: 0 });
    expect(sentMailbox).toHaveLength(0);
  });

  it("skips recipients who stopped reminders", async () => {
    const formId = await makeForm();
    await makeRecipient(formId, { remindersStopped: true });
    expect(await runReminderSweep("job_rem_1", NOW)).toEqual({ sent: 0 });
    expect(sentMailbox).toHaveLength(0);
  });

  it("skips submitted, expired-status, and past-expiry recipients", async () => {
    const formId = await makeForm();
    await makeRecipient(formId, { status: "submitted" }, "submitted@client.com");
    await makeRecipient(formId, { status: "expired" }, "expired@client.com");
    await makeRecipient(formId, { expiresAt: ago(HOUR_MS) }, "past@client.com");
    expect(await runReminderSweep("job_rem_1", NOW)).toEqual({ sent: 0 });
    expect(sentMailbox).toHaveLength(0);
  });

  it("skips a form closed by its date or a withdrawn version, except for people who started", async () => {
    const pastDate = await makeForm();
    await sql`UPDATE form_versions SET definition = jsonb_set(definition, '{settings,closing,closeAt}', '"2026-08-01T00:00:00Z"') WHERE form_id = ${pastDate}`;
    await makeRecipient(pastDate, {}, "dated@client.com");
    const withdrawn = await makeForm();
    await sql`UPDATE form_versions SET withdrawn_at = now() WHERE form_id = ${withdrawn}`;
    await makeRecipient(withdrawn, {}, "withdrawn@client.com");
    await makeRecipient(withdrawn, { status: "started" }, "started@client.com");
    expect(await runReminderSweep("job_rem_1", NOW)).toEqual({ sent: 1 });
    expect(sentMailbox.map((m) => m.to)).toEqual(["started@client.com"]);
  });

  it("skips a form that reached its response limit", async () => {
    const full = await makeForm();
    await sql`UPDATE form_versions SET definition = jsonb_set(definition, '{settings,closing,responseLimit}', '0') WHERE form_id = ${full}`;
    await makeRecipient(full, {}, "full@client.com");
    expect(await runReminderSweep("job_rem_1", NOW)).toEqual({ sent: 0 });
  });

  it("resolves cadence per form: cadenceDays 0 turns one form off while another still sends", async () => {
    const offForm = await makeForm({ reminders: { cadenceDays: 0, cap: 3 } });
    const onForm = await makeForm();
    await makeRecipient(offForm, {}, "off@client.com");
    const onId = await makeRecipient(onForm, {}, "on@client.com");

    expect(await runReminderSweep("job_rem_1", NOW)).toEqual({ sent: 1 });
    expect(sentMailbox).toHaveLength(1);
    expect(sentMailbox[0].to).toBe("on@client.com");
    expect((await row(onId)).reminderCount).toBe(1);
  });

  it("excludes permanent squatters in SQL — a batch of 1 still reaches the due recipient", async () => {
    const offForm = await makeForm({ reminders: { cadenceDays: 0, cap: 3 } });
    const onForm = await makeForm();
    // Both squatters SORT AHEAD of the due recipient (NULL last_reminded_at
    // first, then oldest timestamp): were either still a candidate it would
    // fill the whole batch-of-1, the JS skip would fire, and the due
    // recipient would be starved with sent: 0.
    await makeRecipient(offForm, {}, "cadence0@client.com");
    await makeRecipient(onForm, { reminderCount: 3, lastRemindedAt: ago(30 * DAY_MS) }, "capped@client.com");
    const due = await makeRecipient(onForm, { reminderCount: 1, lastRemindedAt: ago(10 * DAY_MS) }, "due@client.com");

    expect(await runReminderSweep("job_rem_1", NOW, 1)).toEqual({ sent: 1 });
    expect(sentMailbox).toHaveLength(1);
    expect(sentMailbox[0].to).toBe("due@client.com");
    expect((await row(due)).reminderCount).toBe(2);
  });

  it("fresh invites not yet due never fill the batch ahead of a due recipient", async () => {
    const formId = await makeForm();
    // Never reminded (so first in the order) but invited an hour ago: inside
    // the 3-day cadence, not due.
    await makeRecipient(formId, { updatedAt: ago(HOUR_MS) }, "fresh1@client.com");
    await makeRecipient(formId, { updatedAt: ago(HOUR_MS) }, "fresh2@client.com");
    const due = await makeRecipient(formId, { reminderCount: 1, lastRemindedAt: ago(10 * DAY_MS) }, "due@client.com");

    expect(await runReminderSweep("job_rem_1", NOW, 2)).toEqual({ sent: 1 });
    expect(sentMailbox.map((m) => m.to)).toEqual(["due@client.com"]);
    expect((await row(due)).reminderCount).toBe(2);
  });

  it("skips recipients of unpublished forms", async () => {
    const formId = await makeForm({ publish: false });
    await makeRecipient(formId);
    expect(await runReminderSweep("job_rem_1", NOW)).toEqual({ sent: 0 });
    expect(sentMailbox).toHaveLength(0);
  });

  it("audits once when sent > 0 and always enqueues its +1h successor", async () => {
    const formId = await makeForm();
    await makeRecipient(formId);
    expect(await runReminderSweep("job_rem_1", NOW)).toEqual({ sent: 1 });

    const audits = await sweepAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorType: "system", actorId: null, meta: { sent: 1 } });

    let successors = await sweepJobs();
    expect(successors).toHaveLength(1);
    expect(successors[0]).toMatchObject({ status: "pending", idempotencyKey: "reminder.sweep:after:job_rem_1" });
    expect(successors[0].runAt.toISOString()).toBe("2026-08-23T13:00:00.000Z");

    // a zero-sent run audits nothing but still reschedules
    expect(await runReminderSweep("job_rem_2", NOW)).toEqual({ sent: 0 });
    expect(await sweepAudits()).toHaveLength(1);
    successors = await sweepJobs();
    expect(successors.map((j) => j.idempotencyKey).sort()).toEqual([
      "reminder.sweep:after:job_rem_1",
      "reminder.sweep:after:job_rem_2",
    ]);
  });

  it("email_limited stops the whole run: the first send lands, the second candidate stays untouched", async () => {
    await sql`INSERT INTO instance_settings (id, email_daily_ceiling) VALUES ('default', 1)
              ON CONFLICT (id) DO UPDATE SET email_daily_ceiling = 1`;
    try {
      const formId = await makeForm();
      // NULLS FIRST: the never-reminded recipient is ordered ahead of the one
      // reminded 5 days ago, so the send order is deterministic.
      const first = await makeRecipient(formId, {}, "first@client.com");
      const second = await makeRecipient(
        formId,
        { lastRemindedAt: ago(5 * DAY_MS), reminderCount: 1, updatedAt: ago(10 * DAY_MS) },
        "second@client.com",
      );

      expect(await runReminderSweep("job_rem_1", NOW)).toEqual({ sent: 1 });
      expect(sentMailbox).toHaveLength(1);
      expect(sentMailbox[0].to).toBe("first@client.com");
      expect((await row(first)).reminderCount).toBe(1);

      const untouched = await row(second);
      expect(untouched.reminderCount).toBe(1);
      expect(untouched.lastRemindedAt?.toISOString()).toBe(ago(5 * DAY_MS).toISOString());

      // the ceiling holds all day, but the run still audited and rescheduled
      expect((await sweepAudits())[0].meta).toEqual({ sent: 1 });
      expect((await sweepJobs()).map((j) => j.idempotencyKey)).toEqual(["reminder.sweep:after:job_rem_1"]);
    } finally {
      await sql`UPDATE instance_settings SET email_daily_ceiling = 2000 WHERE id = 'default'`;
    }
  });
});

describe("stopReminders", () => {
  it("flips the flag and audits once; a repeat is idempotent with no second audit", async () => {
    const formId = await makeForm();
    const id = await makeRecipient(formId);

    expect(await stopReminders(stopToken(id), NOW)).toEqual({ ok: true });
    const r = await row(id);
    expect(r.remindersStopped).toBe(true);
    expect(r.updatedAt.toISOString()).toBe(NOW.toISOString());

    const audits = await stopAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorType: "respondent",
      actorId: null,
      targetType: "recipient",
      targetId: id,
      meta: { formId },
    });

    expect(await stopReminders(stopToken(id), NOW)).toEqual({ ok: true });
    expect(await stopAudits()).toHaveLength(1);
  });

  it("rejects a tampered token; the route still answers 200 { stopped: true }", async () => {
    const formId = await makeForm();
    const id = await makeRecipient(formId);
    const tampered = `${stopToken(id).slice(0, -2)}xx`;

    expect(await stopReminders(tampered)).toEqual({ ok: false });

    const res = await postStop(stopRequest(tampered));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stopped: true });
    expect((await row(id)).remindersStopped).toBe(false);
  });

  it("the route stops a real recipient", async () => {
    const formId = await makeForm();
    const id = await makeRecipient(formId);

    const res = await postStop(stopRequest(stopToken(id)));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stopped: true });
    expect((await row(id)).remindersStopped).toBe(true);
    expect(await stopAudits()).toHaveLength(1);
  });
});

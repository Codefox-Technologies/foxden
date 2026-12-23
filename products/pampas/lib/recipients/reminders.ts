import { and, asc, eq, gt, inArray, isNull, or, sql as dsql } from "drizzle-orm";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { env } from "@/lib/config/env";
import { db, type DbOrTx } from "@/lib/db/client";
import { forms, formVersions, instanceSettings, recipients } from "@/lib/db/schema";
import { closedState, submittedResponseCount } from "@/lib/forms/closing";
import { renderReminderEmail, sendRespondentEmail } from "@/lib/email/respondent";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { notifyForm } from "@/lib/notifications/service";
import { recentSendFailures, recipientLinkFor, recordSendFailed, SEND_FAILURES_KEPT_MS, SEND_FAILURES_STOP, sendInvite } from "./service";
import { deriveRecipientToken, stopToken, verifyStopToken } from "./tokens";
import { orgName } from "@/lib/config/org";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Row cap per run — the hourly cadence absorbs any backlog. */
const REMINDER_BATCH = 200;
/** After this many failed emails within SEND_FAILURES_KEPT_MS a recipient gets no more reminders by themselves. */
const GIVE_UP_AFTER = 5;

/**
 * Boot-enqueue guard (the `maintenance.retention` pattern): one live
 * reminder chain at a time; the daily boot key dedupes racing boots while
 * still letting a fresh boot recover from a dead prior-day job.
 */
export async function enqueueRemindersOnBoot(
  dbx: DbOrTx = db,
  now = new Date(),
): Promise<void> {
  await enqueueChainOnBoot(dbx, "reminder.sweep", `reminder.sweep:boot:${now.toISOString().slice(0, 10)}`);
}

/**
 * Hourly reminder sweep (§8). Candidates are non-final recipients of
 * published forms, oldest-reminded first (never-reminded ahead of all);
 * cadence and cap resolve per row as the form's settings.reminders
 * override falling back to the instance defaults. The two PERMANENT
 * exclusions — cadence 0 (reminders off) and reminder_count at cap —
 * are enforced in the candidate query itself: filtered only in JS they
 * would occupy LIMIT positions forever (cadence-0 rows sort at the head
 * with NULL last_reminded_at) and starve due recipients behind them; the
 * JS re-checks stay as belt-and-braces. The cadence window is in the
 * query too: a recipient not yet due would otherwise take a LIMIT place,
 * and a batch of fresh invites (never reminded, so first in the order)
 * would starve every due recipient behind it. A send bumps
 * reminder_count and last_reminded_at but NEVER updated_at — the
 * recipient retention clock reads updated_at honestly. `email_limited`
 * stops the whole run (the daily ceiling holds all day). A reminder that
 * cannot be sent is recorded (`recipient.send_failed`) and the run goes on
 * to the next person: that recipient waits a day before the next try, and
 * after GIVE_UP_AFTER failures gets no more. One
 * `system.reminder_sweep` audit when anything was sent; the +1h
 * successor is enqueued before the sweep starts, so a failing run cannot
 * end the chain.
 */
export async function runReminderSweep(
  jobId: string,
  now = new Date(),
  batch = REMINDER_BATCH,
): Promise<{ sent: number }> {
  await enqueueNextRun(db, "reminder.sweep", jobId, new Date(now.getTime() + HOUR_MS));
  const [instance] = await db
    .select({ cadence: instanceSettings.reminderCadenceDays, cap: instanceSettings.reminderCap })
    .from(instanceSettings)
    .limit(1);
  const instanceCadence = instance?.cadence ?? 3;
  const instanceCap = instance?.cap ?? 3;
  const failuresSince = new Date(now.getTime() - SEND_FAILURES_KEPT_MS);

  const rows = await db
    .select({
      id: recipients.id,
      email: recipients.email,
      reminderCount: recipients.reminderCount,
      lastRemindedAt: recipients.lastRemindedAt,
      updatedAt: recipients.updatedAt,
      status: recipients.status,
      formId: forms.id,
      formStatus: forms.status,
      definition: formVersions.definition,
      withdrawnAt: formVersions.withdrawnAt,
      formName: forms.name,
      settings: forms.settings,
      allowedOrigins: forms.allowedOrigins,
      failures: recentSendFailures(failuresSince),
    })
    .from(recipients)
    .innerJoin(forms, eq(forms.id, recipients.formId))
    .leftJoin(formVersions, eq(formVersions.id, forms.publishedVersionId))
    .where(and(
      inArray(recipients.status, ["sent", "opened", "started"]),
      isNull(recipients.deletedAt),
      eq(recipients.remindersStopped, false),
      or(isNull(recipients.expiresAt), gt(recipients.expiresAt, now)),
      eq(forms.status, "published"),
      // Closed by a withdrawn version or a past close date: only people who started (their draft still submits)
      // stay in the batch, so a closed form's list never occupies LIMIT positions. The response limit is checked below.
      or(
        eq(recipients.status, "started"),
        and(
          isNull(formVersions.withdrawnAt),
          dsql`coalesce((${formVersions.definition} -> 'settings' -> 'closing' ->> 'closeAt')::timestamptz > ${now.toISOString()}::timestamptz, true)`,
        ),
      ),
      // Permanent squatters never enter the batch: form override ?? instance
      // default, resolved in SQL so cadence-0 and capped rows can't occupy
      // LIMIT positions and starve due recipients behind them.
      dsql`coalesce((${forms.settings} -> 'reminders' ->> 'cadenceDays')::int, ${instanceCadence}) > 0`,
      dsql`${recipients.reminderCount} < coalesce((${forms.settings} -> 'reminders' ->> 'cap')::int, ${instanceCap})`,
      // Due: last reminder (or, never reminded, the last status change) at least one cadence ago.
      // An address that failed waits a day, and one that keeps failing gets no more: neither may hold a LIMIT place.
      dsql`${recentSendFailures(new Date(now.getTime() - DAY_MS))} = 0`,
      dsql`${recentSendFailures(failuresSince)} < ${GIVE_UP_AFTER}`,
      dsql`coalesce(${recipients.lastRemindedAt}, ${recipients.updatedAt}) <= ${now.toISOString()}::timestamptz - make_interval(days => coalesce((${forms.settings} -> 'reminders' ->> 'cadenceDays')::int, ${instanceCadence}))`,
    ))
    .orderBy(dsql`${recipients.lastRemindedAt} asc nulls first`)
    .limit(batch);

  // A form closed by its date, its limit or a withdrawn version keeps status published, but a link that opens onto
  // "closed" is no reminder. Someone who started still gets one: their draft submits after the form closes.
  const closedByForm = new Map<string, boolean>();
  const closedForNew = async (r: (typeof rows)[number]): Promise<boolean> => {
    if (!r.definition) return true;
    const known = closedByForm.get(r.formId);
    if (known !== undefined) return known;
    const closed = closedState(r.formStatus, r.definition, await submittedResponseCount(r.formId), now, r.withdrawnAt).closed;
    closedByForm.set(r.formId, closed);
    return closed;
  };

  let sent = 0;
  let failedInARow = 0;
  for (const r of rows) {
    if (r.status !== "started" && await closedForNew(r)) continue;
    const override = r.settings.reminders;
    const cadenceDays = override?.cadenceDays ?? instanceCadence;
    const cap = override?.cap ?? instanceCap;
    if (cadenceDays === 0) continue; // belt-and-braces: the WHERE already excludes these
    if (r.reminderCount >= cap) continue;
    const lastActivity = r.lastRemindedAt ?? r.updatedAt;
    if (lastActivity.getTime() > now.getTime() - cadenceDays * DAY_MS) continue;
    if (!r.email) continue; // email nulled by hard delete — nothing to address

    const rendered = renderReminderEmail({
      formName: r.formName,
      orgName: orgName(),
      link: recipientLinkFor(r, deriveRecipientToken(r.id)),
      stopUrl: `${env().FORMS_ORIGIN}/stop/${stopToken(r.id)}`,
    });
    let result: Awaited<ReturnType<typeof sendRespondentEmail>>;
    try {
      result = await sendRespondentEmail({ to: r.email, emailType: "reminder", ...rendered }, now);
    } catch (err) {
      await recordSendFailed({ type: "system" }, r.formId, r.id, "reminder", err);
      // Told once per person, not on every daily try.
      if (r.failures === 0) await notifyForm(db, { event: "reminder.failed", formId: r.formId });
      failedInARow += 1;
      if (failedInARow >= SEND_FAILURES_STOP) break;
      continue;
    }
    if (!result.ok) break; // email_limited — the ceiling holds all day, stop the run
    failedInARow = 0;

    await db
      .update(recipients)
      .set({ reminderCount: dsql`${recipients.reminderCount} + 1`, lastRemindedAt: now })
      .where(eq(recipients.id, r.id));
    sent += 1;
  }

  if (sent > 0) {
    await writeAudit(db, { actor: { type: "system" }, action: "system.reminder_sweep", meta: { sent } });
  }
  return { sent };
}

/**
 * Form-scoped send-now (§11's `send_reminders`): invites every `created`
 * recipient via the existing sendInvite loop, then reminder emails to
 * `sent`/`opened`/`started` — honouring `remindersStopped`, expiry, the
 * per-form reminder cap and the outbound email limits, but ignoring the
 * cadence configuration entirely (window AND cadenceDays 0): the cadence
 * governs the automatic sweep; an explicit operator send is precisely the
 * escape hatch for forms whose automatic reminders are off. `skipped`
 * counts examined-but-excluded recipients; `email_limited` stops the whole
 * run (the daily ceiling holds all day) without counting the untried rest.
 * `failed` counts the ones the mail service did not take: the run goes on to
 * the next person, SEND_FAILURES_STOP in a row end that half of it, and the
 * people who failed before are tried last.
 * Batch cap REMINDER_BATCH across both loops. One `recipient.remind_now`
 * audit with the counts, under the PASSED actor.
 */
export async function sendRemindersNow(
  formId: string,
  actor: Actor,
  now: Date = new Date(),
): Promise<{ invited: number; reminded: number; skipped: number; failed: number }> {
  const [instance] = await db
    .select({ cap: instanceSettings.reminderCap })
    .from(instanceSettings)
    .limit(1);
  const instanceCap = instance?.cap ?? 3;

  let invited = 0, reminded = 0, skipped = 0, failed = 0;
  let failedInARow = 0;
  const failuresLast = asc(recentSendFailures(new Date(now.getTime() - SEND_FAILURES_KEPT_MS)));
  let limited = false;

  // Both candidate sets snapshot BEFORE any send: the invite loop advances
  // its recipients to 'sent', and a live reminder query after it would remind
  // the freshly-invited in the same run.
  const created = await db
    .select({ id: recipients.id, expiresAt: recipients.expiresAt })
    .from(recipients)
    .where(and(eq(recipients.formId, formId), eq(recipients.status, "created"), isNull(recipients.deletedAt)))
    .orderBy(failuresLast, asc(recipients.createdAt))
    .limit(REMINDER_BATCH);
  const candidates = await db
    .select({
      id: recipients.id,
      email: recipients.email,
      reminderCount: recipients.reminderCount,
      remindersStopped: recipients.remindersStopped,
      expiresAt: recipients.expiresAt,
      formName: forms.name,
      settings: forms.settings,
      allowedOrigins: forms.allowedOrigins,
    })
    .from(recipients)
    .innerJoin(forms, eq(forms.id, recipients.formId))
    .where(and(eq(recipients.formId, formId), isNull(recipients.deletedAt), inArray(recipients.status, ["sent", "opened", "started"])))
    .orderBy(failuresLast, dsql`${recipients.lastRemindedAt} asc nulls first`)
    .limit(REMINDER_BATCH - created.length);

  for (const r of created) {
    if (r.expiresAt !== null && r.expiresAt.getTime() <= now.getTime()) { skipped += 1; continue; }
    const result = await sendInvite(formId, actor, r.id, now);
    if (!result.ok && (result.code === "email_limited" || result.code === "mail_off")) { limited = true; break; } // neither lifts within this run
    if (!result.ok && result.code === "send_failed") {
      failed += 1;
      failedInARow += 1;
      if (failedInARow >= SEND_FAILURES_STOP) break;
      continue;
    }
    if (!result.ok) { skipped += 1; continue; } // recipient_not_found: email nulled by hard delete, or the row raced away
    invited += 1;
    failedInARow = 0;
  }

  if (!limited) {
    failedInARow = 0;
    for (const r of candidates) {
      const cap = r.settings.reminders?.cap ?? instanceCap;
      if (r.remindersStopped || r.reminderCount >= cap || !r.email
        || (r.expiresAt !== null && r.expiresAt.getTime() <= now.getTime())) {
        skipped += 1;
        continue;
      }
      const rendered = renderReminderEmail({
        formName: r.formName,
        orgName: orgName(),
        link: recipientLinkFor(r, deriveRecipientToken(r.id)),
        stopUrl: `${env().FORMS_ORIGIN}/stop/${stopToken(r.id)}`,
      });
      let result: Awaited<ReturnType<typeof sendRespondentEmail>>;
      try {
        result = await sendRespondentEmail({ to: r.email, emailType: "reminder", ...rendered }, now);
      } catch (err) {
        await recordSendFailed(actor, formId, r.id, "reminder", err);
        failed += 1;
        failedInARow += 1;
        if (failedInARow >= SEND_FAILURES_STOP) break;
        continue;
      }
      if (!result.ok) break; // email_limited — the ceiling holds all day, stop the run
      failedInARow = 0;
      await db
        .update(recipients)
        .set({ reminderCount: dsql`${recipients.reminderCount} + 1`, lastRemindedAt: now })
        .where(eq(recipients.id, r.id));
      reminded += 1;
    }
  }

  await writeAudit(db, {
    actor,
    action: "recipient.remind_now",
    targetType: "form",
    targetId: formId,
    meta: { formId, invited, reminded, skipped, failed },
  });
  return { invited, reminded, skipped, failed };
}

/**
 * Flip reminders_stopped for the recipient a stop token names. Idempotent:
 * a repeat (or a valid token whose recipient is gone) still answers ok,
 * but only an actual flip writes the respondent audit. Invalid token →
 * `{ ok: false }` — the route answers 200 either way (no-oracle).
 */
export async function stopReminders(
  token: string,
  now = new Date(),
): Promise<{ ok: true } | { ok: false }> {
  const recipientId = verifyStopToken(token);
  if (!recipientId) return { ok: false };
  await db.transaction(async (tx) => {
    const rows = await tx
      .update(recipients)
      .set({ remindersStopped: true, updatedAt: now })
      .where(and(eq(recipients.id, recipientId), eq(recipients.remindersStopped, false)))
      .returning({ formId: recipients.formId });
    if (rows.length === 0) return; // already stopped or deleted — no second audit
    await writeAudit(tx, {
      actor: { type: "respondent" },
      action: "recipient.stop_reminders",
      targetType: "recipient",
      targetId: recipientId,
      meta: { formId: rows[0].formId },
    });
  });
  return { ok: true };
}

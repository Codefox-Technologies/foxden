import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { closeOfBusiness, isWithinBusinessHours, nextSendWindow } from "@/common/business-days";
import { businessTimeZone } from "@/config/env";
import { normalizePhone } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import { calls as callsTable, contacts, tasks } from "@/db/schema";
import { enqueueJob } from "@/modules/jobs/service";
import { createTask } from "@/modules/tasks/service";
import { recentAttemptsFrom, sameCaller } from "./repeat-callers";
import { notificationRule } from "@/modules/notifications/rules";
import { catalogue } from "@/common/catalogue";
import { DEFAULT_LEAD_NOUN } from "@/modules/leads/noun";
import { dateLocale } from "@/common/date-format";

/** The rescue's words are the catalogue's (INT-12, the configuration plan's Day 8). */
const words = () => catalogue("popups", { leadNoun: DEFAULT_LEAD_NOUN });

/**
 * The rescue: a missed inbound call becomes a task and a push (play C1, I-6).
 *
 * ## What actually triggers it
 *
 * An inbound call that did not connect — NOT the `event: "missed"` discriminator.
 * That distinction is the difference between a feature and a demo: CloudTalk's
 * live Automation is "call ended", which fires for an unanswered inbound call
 * and posts no event kind at all. Production is carrying 28 such rows over 120
 * days, every one of them `inbound` / `no_answer` / `connected: false`, and
 * gating on the discriminator would have left all of them — and every one that
 * follows — exactly as invisible as they are now.
 *
 * ## What it does NOT do
 *
 * It never creates a contact. A contact born from a phone call has no name, and
 * whatever goes in the name field — the number, "Unknown caller", a timestamp —
 * is a row in the picker, the count, the export and every list a rep scans,
 * forever, for what may have been a wrong number. `calls.external_number` is
 * kept precisely so the call relinks when the real person is added, and
 * `createOrMergeContact` already runs that relink: a rep who rings back, learns
 * it was Thabo at Vantage and creates Thabo gets all four earlier calls on his
 * timeline without doing anything.
 */

/**
 * Text of the task. For a stranger it is the only place the caller is described
 * at all, so it names the number and says there is no contact. For somebody we
 * already know it names them instead — the task is already linked to that
 * contact and routed to whoever owns them, and telling the rep "there is no
 * contact for this number yet" on top of that is an instruction to create a
 * second one.
 */
export function rescueTaskTitle(number: string, attempts: number, name: string | null = null): string {
  const t = words();
  const who = name ? t("callBackNamed", { name, number }) : number;
  return attempts >= 2 ? t("callBackAttempt", { who, attempts }) : t("callBack", { who });
}

export function rescueTaskBody(
  attempts: readonly { startedAt: Date }[],
  zone?: string,
  name: string | null = null,
): string {
  const when = attempts
    .map((a) =>
      a.startedAt.toLocaleString(dateLocale(), {
        timeZone: zone,
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }),
    )
    .join(", ");
  const t = words();
  const lead =
    attempts.length > 1
      ? t("missedCallsRepeat", { count: attempts.length, who: name ?? t("thisNumber") })
      : name
        ? t("missedCallKnown", { name })
        : t("missedCallStranger");
  return `${lead}\n${t("attempts", { when })}`;
}

/** First and last name as a rep reads them, or null when both are blank. */
function fullName(firstName: string | null, lastName: string | null): string | null {
  return [firstName, lastName].filter(Boolean).join(" ").trim() || null;
}

/**
 * What a rescue calls the contact it is chasing: null only when there is no
 * contact, and never blank. A contact whose name was cleared by an edit
 * (`update_contact` accepts an empty first name) falls back to their email, and
 * past that to a label. The email is tested with `||` because clearing it stores
 * "", not NULL. A blank here would put the "no contact for this number" sentence
 * back on somebody who has one, and send a push that names nobody.
 */
export async function rescueContactName(tx: DbOrTx, contactId: string | null | undefined): Promise<string | null> {
  if (!contactId) return null;
  const [row] = await tx
    .select({ firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email })
    .from(contacts)
    .where(eq(contacts.id, contactId))
    .limit(1);
  if (!row) return null;
  return fullName(row.firstName, row.lastName) ?? (row.email?.trim() || words()("unnamedContact"));
}

/**
 * Is this number one an operator has told us to ignore?
 *
 * Settings, not code, because without it somebody switches the whole play off to
 * stop one caller — the recruiter who rings every Tuesday. Compared through
 * `sameCaller`, so a blocklist entry written with spaces still blocks.
 */
function isBlockedNumber(externalNumber: string | null | undefined, blocklist: readonly string[]): boolean {
  return blocklist.some((entry) => sameCaller(entry, externalNumber));
}

/** The open rescue task already chasing this caller, if one exists. */
async function openRescueTaskFor(
  tx: DbOrTx,
  externalNumber: string | null | undefined,
): Promise<{ taskId: string; callId: string; contactId: string | null } | null> {
  const normalized = normalizePhone(externalNumber);
  if (!normalized) return null;

  // Through the call rather than through a contact, because a stranger has none.
  // When the task does carry a contact, that comes back too, so the text can name
  // them. Open rescue tasks are a handful, so the number is confirmed in JS for
  // the same reason the attempt query does it.
  const rows = await tx
    .select({
      taskId: tasks.id,
      callId: tasks.callId,
      contactId: tasks.contactId,
      externalNumber: callsTable.externalNumber,
    })
    .from(tasks)
    .innerJoin(callsTable, eq(tasks.callId, callsTable.id))
    .where(and(and(isNull(tasks.completedAt),isNull(tasks.dismissedAt)), sql`${tasks.callId} IS NOT NULL`))
    .orderBy(desc(tasks.createdAt))
    .limit(200);

  const match = rows.find((row) => sameCaller(row.externalNumber, normalized));
  return match?.callId ? { taskId: match.taskId, callId: match.callId, contactId: match.contactId } : null;
}

interface RescueResult {
  taskId: string | null;
  attempts: number;
  escalated: boolean;
  /** Why nothing was raised, when nothing was: the rescue switched off (its rule, PROC-17) among them. */
  skipped?: "no_number" | "blocked" | "off";
}

export async function rescueMissedCall(
  tx: DbOrTx,
  input: {
    callId: string;
    externalNumber: string | null;
    contactId: string | null;
    ownerId: string | null;
    blocklist: readonly string[];
  },
  now = new Date(),
): Promise<RescueResult> {
  // A withheld or unparseable number gets its call row and nothing else. There
  // is nobody to ring back, so a task would be a chore with no action in it.
  if (!normalizePhone(input.externalNumber)) {
    return { taskId: null, attempts: 0, escalated: false, skipped: "no_number" };
  }
  if (isBlockedNumber(input.externalNumber, input.blocklist)) {
    return { taskId: null, attempts: 0, escalated: false, skipped: "blocked" };
  }
  const rule = await notificationRule(tx, "missed_call");
  if (!rule.enabled) return { taskId: null, attempts: 0, escalated: false, skipped: "off" };
  const escalateAt = rule.escalateAt ?? 2;

  const attempts = await recentAttemptsFrom(tx, input.externalNumber, now);
  const number = input.externalNumber ?? "";
  // Due the same business day. `firstResponseDueAt` is the NEXT business day —
  // right for a website enquiry, wrong for somebody who is trying to reach us
  // right now — so this is the close of the working day the call belongs to:
  // today's, or the next one's when today's is over or it is the weekend.
  const dueAt = closeOfBusiness(now);

  const existing = await openRescueTaskFor(tx, input.externalNumber);
  // Named after the contact the task carries once this call is written: on an
  // escalation that is the COALESCE below — the one it already had, else the one
  // this call matched — and on a new task, the one this call matched.
  const name = await rescueContactName(tx, existing?.contactId ?? input.contactId);
  if (existing) {
    // Escalated, never duplicated. A second open task for the same number is two
    // reps ringing the same stranger, and it is how a queue stops being read.
    await tx
      .update(tasks)
      .set({
        title: rescueTaskTitle(number, attempts.length, name),
        body: rescueTaskBody(attempts, businessTimeZone(), name),
        dueAt,
        // NOT repointed at the newest attempt. `tasks.call_id` cascades, so a
        // task that follows the latest call dies when somebody deletes that one
        // row — taking the chase for all four attempts with it. Anchored to the
        // call that raised it instead; every attempt is listed in the body, and
        // the number links to the filtered call list where the recordings are.
        // Whatever we have learned since the task was raised. A stranger who
        // rings twice and is then added as a contact between the two calls must
        // end up with an OWNED task: an unowned one gets no reminder and no
        // morning digest, so dropping these here was the difference between a
        // task that chases somebody and a task that sits.
        //
        // COALESCE, never overwrite: a human who assigned this task keeps it,
        // and a contact we matched once is not un-matched by a later call from
        // the same number arriving before the relink.
        ownerId: sql`coalesce(${tasks.ownerId}, ${input.ownerId})`,
        contactId: sql`coalesce(${tasks.contactId}, ${input.contactId})`,
      })
      .where(eq(tasks.id, existing.taskId));
    await queueRescuePush(tx, { externalNumber: number, taskId: existing.taskId }, now);
    return { taskId: existing.taskId, attempts: attempts.length, escalated: attempts.length >= escalateAt };
  }

  const taskId = await createTask(tx, {
    title: rescueTaskTitle(number, attempts.length, name),
    body: rescueTaskBody(attempts, businessTimeZone(), name),
    // The number's contact owner where there is one, and otherwise unassigned in
    // the shared queue — the rule inbound leads already follow.
    ownerId: input.ownerId,
    contactId: input.contactId,
    callId: input.callId,
    dueAt,
    kind: "call",
  });
  await queueRescuePush(tx, { externalNumber: number, taskId }, now);
  return { taskId, attempts: attempts.length, escalated: attempts.length >= escalateAt };
}

interface MissedCallerRow {
  /** The most recent call from this caller — the one with the recording. */
  callId: string;
  externalNumber: string | null;
  lastCallAt: Date;
  attempts: number;
  contactId: string | null;
  contactName: string | null;
  /** The open call-back task, when one is chasing them. */
  taskId: string | null;
  /** An operator has told us to ignore this number. */
  blocked: boolean;
}

/**
 * Who has rung us and not been rung back — one row per CALLER, not per call.
 *
 * This is the read the play is really asking for, and until now there was no way
 * to get it at all: an unmatched call writes no activity, so every timeline,
 * every brief and every MCP tool that reads activities is blind to it. Reports →
 * Calls does list the rows, one per dial, which answers "how many" and not "who,
 * and how many times" — and the second question is the one that finds a buyer.
 */
export async function listMissedCallers(
  db: DbOrTx,
  opts: { periodDays?: number; limit?: number; offset?: number; blocklist?: readonly string[] } = {},
): Promise<MissedCallerRow[]> {
  const periodDays = opts.periodDays ?? 30;
  const since = new Date(Date.now() - periodDays * 24 * 60 * 60_000);

  const rows = await db
    .select({
      callId: callsTable.id,
      externalNumber: callsTable.externalNumber,
      startedAt: callsTable.startedAt,
      contactId: callsTable.contactId,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      taskId: tasks.id,
    })
    .from(callsTable)
    .leftJoin(contacts, eq(callsTable.contactId, contacts.id))
    .leftJoin(tasks, and(eq(tasks.callId, callsTable.id), and(isNull(tasks.completedAt),isNull(tasks.dismissedAt))))
    .where(
      and(
        eq(callsTable.direction, "inbound"),
        eq(callsTable.connected, false),
        gte(callsTable.startedAt, since),
      ),
    )
    .orderBy(desc(callsTable.startedAt))
    .limit(1000);

  // Folded in JS rather than SQL for the reason `repeat-callers.ts` explains at
  // length: two spellings of one number are one caller, and only
  // `normalizePhone` knows that.
  const byCaller: MissedCallerRow[] = [];
  for (const row of rows) {
    const existing = byCaller.find((c) => sameCaller(c.externalNumber, row.externalNumber));
    if (existing) {
      existing.attempts += 1;
      existing.taskId ??= row.taskId;
      continue;
    }
    byCaller.push({
      callId: row.callId,
      externalNumber: row.externalNumber,
      lastCallAt: row.startedAt,
      attempts: 1,
      contactId: row.contactId,
      contactName: row.contactId ? fullName(row.firstName, row.lastName) : null,
      taskId: row.taskId,
      blocked: isBlockedNumber(row.externalNumber, opts.blocklist ?? []),
    });
  }
  // Most attempts first: a stranger who keeps trying is the point of the list.
  byCaller.sort((a, b) => b.attempts - a.attempts || b.lastCallAt.getTime() - a.lastCallAt.getTime());
  const offset = Math.max(opts.offset ?? 0, 0);
  return byCaller.slice(offset, offset + (opts.limit ?? 100));
}

/**
 * One push per number per hour, whatever arrives, and never in the middle of the
 * night.
 *
 * Both rules ride the outbox rather than a counter: the unique idempotency key
 * IS the hourly cap (a caller redialling three times in ninety seconds enqueues
 * one job and two no-ops), and `runAt` IS quiet hours (a 03:00 call gets its
 * task now and its pop-up when the working day starts). Nothing to reset, and
 * nothing that can drift out of step with the job that sends it.
 */
async function queueRescuePush(
  tx: DbOrTx,
  input: { externalNumber: string; taskId: string },
  now: Date,
): Promise<void> {
  const normalized = normalizePhone(input.externalNumber) ?? input.externalNumber;
  // Bucketed on the instant the push will be SENT, not on the call's own clock
  // hour. Those are the same thing during the working day and very different
  // outside it: four calls at 02:10, 03:10, 04:10 and 05:10 are four different
  // call-hours that all defer to the same 09:00 slot, so keying on the call
  // would enqueue four jobs that all fire together — a burst, at exactly the
  // moment the cap exists to prevent one.
  const runAt = isWithinBusinessHours(now) ? now : nextSendWindow(now);
  const hourBucket = Math.floor(runAt.getTime() / (60 * 60_000));
  await enqueueJob(
    tx,
    "call.missed_push",
    { externalNumber: input.externalNumber, taskId: input.taskId },
    { idempotencyKey: `missed-call-push:${normalized}:${hourBucket}`, runAt },
  );
}

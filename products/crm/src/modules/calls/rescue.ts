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

const words = () => catalogue("popups", { leadNoun: DEFAULT_LEAD_NOUN });

/**
 * Triggered by an inbound call that did not connect, not by `event: "missed"`: CloudTalk's "call ended"
 * automation posts no event kind for an unanswered call. Never creates a contact, which would have no name
 * and might be a wrong number: `calls.external_number` is kept so the calls relink when the real person is
 * added (`createOrMergeContact`).
 */

/**
 * For a stranger, the number and that there is no contact. For a known person, their name: "there is no
 * contact" would tell the rep to create a second one.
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
 * Null only when there is no contact, never blank: a cleared name falls back to the email, then to a
 * label. The email is tested with `||` because clearing it stores "", not NULL.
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
 * A setting, so nobody switches the whole rescue off to stop one caller. Compared through `sameCaller`, so
 * an entry written with spaces still blocks.
 */
function isBlockedNumber(externalNumber: string | null | undefined, blocklist: readonly string[]): boolean {
  return blocklist.some((entry) => sameCaller(entry, externalNumber));
}

async function openRescueTaskFor(
  tx: DbOrTx,
  externalNumber: string | null | undefined,
): Promise<{ taskId: string; callId: string; contactId: string | null } | null> {
  const normalized = normalizePhone(externalNumber);
  if (!normalized) return null;

  // Through the call rather than through a contact, because a stranger has none. Numbers are confirmed in
  // JS, as in the attempt query.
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
  /** `off`: the rescue is switched off in its rule. */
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
  // A withheld or unparseable number gets its call row only: there is nobody to ring back.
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
  // The close of the working day the call belongs to, not `firstResponseDueAt`, which is the next business
  // day and too late for somebody trying to reach us now.
  const dueAt = closeOfBusiness(now);

  const existing = await openRescueTaskFor(tx, input.externalNumber);
  // Must be the contact the task carries once this call is written: on an escalation, the COALESCE below; on
  // a new task, the one this call matched.
  const name = await rescueContactName(tx, existing?.contactId ?? input.contactId);
  if (existing) {
    // Escalated, never duplicated: a second open task for a number is two reps ringing the same stranger.
    await tx
      .update(tasks)
      .set({
        title: rescueTaskTitle(number, attempts.length, name),
        body: rescueTaskBody(attempts, businessTimeZone(), name),
        dueAt,
        // The task stays on the call that raised it: `tasks.call_id` cascades, so one that followed the latest
        // call would die with that row. The owner and contact are filled in when they are learned later, since an
        // unowned task gets no reminder. COALESCE, never overwrite: a person who assigned this task keeps it.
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
    // The number's contact owner, otherwise unassigned in the shared queue, as inbound leads are.
    ownerId: input.ownerId,
    contactId: input.contactId,
    callId: input.callId,
    dueAt,
    kind: "call",
  });
  await queueRescuePush(tx, { externalNumber: number, taskId }, now);
  return { taskId, attempts: attempts.length, escalated: attempts.length >= escalateAt };
}

/**
 * A missed call Cape recorded raises no task here: Cape's Follow-ups holds the one to-do. Its owner is
 * told once per number per hour, inside working hours and while the missed-call rule is on. A call nobody
 * owns tells nobody.
 */
export async function tellOwnerCapeHasIt(
  tx: DbOrTx,
  input: { externalNumber: string | null; contactId: string | null; ownerId: string | null; blocklist: readonly string[] },
  now = new Date(),
): Promise<{ told: boolean }> {
  if (!input.ownerId || !input.contactId || !normalizePhone(input.externalNumber)) return { told: false };
  if (isBlockedNumber(input.externalNumber, input.blocklist)) return { told: false };
  if (!(await notificationRule(tx, "missed_call")).enabled) return { told: false };
  const number = input.externalNumber ?? "";
  const runAt = isWithinBusinessHours(now) ? now : nextSendWindow(now);
  const hourBucket = Math.floor(runAt.getTime() / (60 * 60_000));
  await enqueueJob(
    tx,
    "call.missed_push",
    { externalNumber: number, contactId: input.contactId, ownerId: input.ownerId, waitingIn: "cape" },
    { idempotencyKey: `missed-call-cape:${normalizePhone(number) ?? number}:${hourBucket}`, runAt },
  );
  return { told: true };
}

interface MissedCallerRow {
  callId: string;
  externalNumber: string | null;
  lastCallAt: Date;
  attempts: number;
  contactId: string | null;
  contactName: string | null;
  /** The open call-back task, when there is one. */
  taskId: string | null;
  /** On the operator's ignore list. */
  blocked: boolean;
}

/**
 * One row per caller, not per call. An unmatched call writes no activity, so nothing that reads the
 * timeline sees it.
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

  // Folded in JS, not SQL: only `normalizePhone` knows that two spellings are one caller (see
  // `repeat-callers.ts`).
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
  byCaller.sort((a, b) => b.attempts - a.attempts || b.lastCallAt.getTime() - a.lastCallAt.getTime());
  const offset = Math.max(opts.offset ?? 0, 0);
  return byCaller.slice(offset, offset + (opts.limit ?? 100));
}

/**
 * One push per number per hour, never at night. The unique idempotency key is the hourly cap, and `runAt`
 * is the quiet hours.
 */
async function queueRescuePush(
  tx: DbOrTx,
  input: { externalNumber: string; taskId: string },
  now: Date,
): Promise<void> {
  const normalized = normalizePhone(input.externalNumber) ?? input.externalNumber;
  // Bucketed on when the push will be sent, not on the call's own hour: four calls in one night would
  // otherwise be four jobs that all fire at 09:00.
  const runAt = isWithinBusinessHours(now) ? now : nextSendWindow(now);
  const hourBucket = Math.floor(runAt.getTime() / (60 * 60_000));
  await enqueueJob(
    tx,
    "call.missed_push",
    { externalNumber: input.externalNumber, taskId: input.taskId },
    { idempotencyKey: `missed-call-push:${normalized}:${hourBucket}`, runAt },
  );
}

import { and, asc, count, desc, eq, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { identities, suiteMcpScheduleRuns, suiteMcpSchedules, type SuiteMcpScheduleRow } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import * as copy from "@/modules/notifications/copy";
import { conn, consoleStaff, inbox } from "@/modules/notifications/service";
import { TOPIC } from "@/modules/notifications/topics";
import { deciders } from "@/modules/suite-waiting/service";
import {
  describeSchedule,
  MAX_SCHEDULES_PER_IDENTITY,
  nextRunAt,
  readSchedule,
  type Schedule,
  type ScheduledJobView,
} from "@/suite-mcp/schedule";
import type { RunResult } from "@/suite-mcp/runner";

/** Every write here puts its audit row in the same transaction as the act. */
const ENTITY = "suite_schedule";

function toView(row: SuiteMcpScheduleRow): ScheduledJobView {
  const schedule = readSchedule(row.schedule);
  return {
    id: row.id,
    tool: row.tool,
    label: row.label,
    schedule: schedule ? describeSchedule(schedule) : "unreadable schedule",
    status: row.status,
    nextRunAt: row.nextRunAt?.toISOString() ?? null,
    pausedReason: row.pausedReason,
    runCount: row.runCount,
    lastRunAt: row.lastRunAt?.toISOString() ?? null,
    lastOutcome: row.lastOutcome ?? null,
    lastErrorCode: row.lastErrorCode,
    lastSummary: row.lastSummary,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Its person, or the Owners for an agent. Never fails the run it reports. */
async function tell(db: Db, identityId: string, words: copy.Copy): Promise<void> {
  try {
    const staff = new Set(await consoleStaff(db));
    for (const id of await deciders(db, identityId)) {
      // The list of jobs is a console page; without the console, their own connections page is where to reconnect.
      const href = staff.has(id) ? "/assistants#scheduled" : "/connections";
      await inbox.notify(conn(db), { to: [id], topic: TOPIC.schedule.id, tone: "warning", ...words, href });
    }
  } catch (error) {
    console.warn(`[suite-schedules] notice not written: ${String(error).slice(0, 200)}`);
  }
}

/** Null for a one-off, which has no next time. */
const repeats = (raw: unknown): string | null => {
  const schedule = readSchedule(raw);
  return schedule && schedule.kind !== "once" ? describeSchedule(schedule) : null;
};

const worked = (outcome: SuiteMcpScheduleRow["lastOutcome"]) => outcome === null || outcome === "succeeded";

type CreateScheduleResult = { ok: true; job: ScheduledJobView } | { ok: false; code: "limit_reached" };

/**
 * The per-identity cap is counted under an advisory lock on the identity, so two creates racing cannot both
 * take the last place.
 */
export async function createSchedule(
  db: Db,
  input: {
    identityId: string;
    keyId: string;
    tool: string;
    arguments: Record<string, unknown>;
    label: string | null;
    schedule: Schedule;
    nextRunAt: Date;
  },
): Promise<CreateScheduleResult> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`suite_schedule:${input.identityId}`}))`);
    const [held] = await tx
      .select({ n: count() })
      .from(suiteMcpSchedules)
      .where(
        and(eq(suiteMcpSchedules.identityId, input.identityId), inArray(suiteMcpSchedules.status, ["active", "paused"])),
      );
    if ((held?.n ?? 0) >= MAX_SCHEDULES_PER_IDENTITY) return { ok: false as const, code: "limit_reached" as const };
    const [row] = await tx
      .insert(suiteMcpSchedules)
      .values({
        id: newId("sch"),
        identityId: input.identityId,
        keyId: input.keyId,
        tool: input.tool,
        arguments: input.arguments,
        label: input.label,
        schedule: input.schedule,
        nextRunAt: input.nextRunAt,
      })
      .returning();
    await writeAudit(tx, {
      actorIdentityId: input.identityId,
      action: "suite_schedule.created",
      entityType: ENTITY,
      entityId: row!.id,
      // The tool and when, never the arguments: every admin reads this table.
      after: { tool: input.tool, schedule: describeSchedule(input.schedule), keyId: input.keyId },
    });
    return { ok: true as const, job: toView(row!) };
  });
}

/**
 * A job deliberately ignores its key's expiry (only a revoke ends it), so a key in this set must stay listed
 * with a Revoke action after it expires.
 */
export async function keysRunningSchedules(db: DbOrTx, keyIds: readonly string[]): Promise<Set<string>> {
  if (keyIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ keyId: suiteMcpSchedules.keyId })
    .from(suiteMcpSchedules)
    .where(and(inArray(suiteMcpSchedules.keyId, [...keyIds]), eq(suiteMcpSchedules.status, "active")));
  return new Set(rows.map((row) => row.keyId));
}

const liveFirst = sql`case when ${suiteMcpSchedules.status} in ('active', 'paused') then 0 else 1 end`;

export async function listSchedulesFor(db: DbOrTx, identityId: string, limit = 100): Promise<ScheduledJobView[]> {
  const rows = await db
    .select()
    .from(suiteMcpSchedules)
    .where(eq(suiteMcpSchedules.identityId, identityId))
    .orderBy(liveFirst, desc(suiteMcpSchedules.createdAt))
    .limit(limit);
  return rows.map(toView);
}

export interface ScheduledJobWithOwner extends ScheduledJobView {
  identityId: string;
  email: string;
  name: string | null;
}

export async function listAllSchedules(
  db: DbOrTx,
  options: { identityId?: string; limit?: number } = {},
): Promise<ScheduledJobWithOwner[]> {
  const rows = await db
    .select({ job: suiteMcpSchedules, email: identities.email, name: identities.name })
    .from(suiteMcpSchedules)
    .innerJoin(identities, eq(suiteMcpSchedules.identityId, identities.id))
    .where(options.identityId ? eq(suiteMcpSchedules.identityId, options.identityId) : undefined)
    .orderBy(liveFirst, desc(suiteMcpSchedules.createdAt))
    .limit(Math.min(options.limit ?? 300, 500));
  return rows.map((r) => ({ ...toView(r.job), identityId: r.job.identityId, email: r.email, name: r.name }));
}

type ScheduleAction = "cancel" | "pause" | "resume";

type SetStatusResult =
  | { ok: true; job: ScheduledJobView }
  | { ok: false; code: "not_found" | "not_applicable"; status?: string };

const FROM: Record<ScheduleAction, ReadonlyArray<SuiteMcpScheduleRow["status"]>> = {
  cancel: ["active", "paused"],
  pause: ["active"],
  resume: ["paused"],
};

/**
 * `ownerIdentityId` scopes it to that person's own jobs; omit it for an owner, who may act on anyone's.
 * Resuming computes the next run from now, so a paused job never fires a backlog. `keyId` rebinds the job to
 * the connection that resumed it: the old one may be the reason it paused.
 */
export async function setScheduleStatus(
  db: Db,
  input: {
    id: string;
    action: ScheduleAction;
    actorIdentityId: string;
    ownerIdentityId?: string;
    keyId?: string;
    now?: Date;
  },
): Promise<SetStatusResult> {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    const scope = input.ownerIdentityId
      ? and(eq(suiteMcpSchedules.id, input.id), eq(suiteMcpSchedules.identityId, input.ownerIdentityId))
      : eq(suiteMcpSchedules.id, input.id);
    const [row] = await tx.select().from(suiteMcpSchedules).where(scope).for("update").limit(1);
    if (!row) return { ok: false as const, code: "not_found" as const };
    if (!FROM[input.action].includes(row.status)) {
      return { ok: false as const, code: "not_applicable" as const, status: row.status };
    }

    let patch: Partial<SuiteMcpScheduleRow>;
    if (input.action === "cancel") {
      patch = { status: "cancelled", nextRunAt: null, cancelledBy: input.actorIdentityId };
    } else if (input.action === "pause") {
      patch = { status: "paused", nextRunAt: null, pausedReason: "owner" };
    } else {
      const schedule = readSchedule(row.schedule);
      if (!schedule) return { ok: false as const, code: "not_applicable" as const, status: "unreadable" };
      const next =
        schedule.kind === "once"
          ? Math.max(Date.parse(schedule.runAt), now.getTime())
          : (nextRunAt(schedule, now.getTime(), null) ?? now.getTime());
      patch = {
        status: "active",
        nextRunAt: new Date(next),
        pausedReason: null,
        ...(input.keyId ? { keyId: input.keyId } : {}),
      };
    }
    const [updated] = await tx
      .update(suiteMcpSchedules)
      .set({ ...patch, updatedAt: now })
      .where(eq(suiteMcpSchedules.id, row.id))
      .returning();
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: `suite_schedule.${input.action === "cancel" ? "cancelled" : input.action === "pause" ? "paused" : "resumed"}`,
      entityType: ENTITY,
      entityId: row.id,
      before: { status: row.status, keyId: row.keyId },
      after: { status: updated!.status, keyId: updated!.keyId, owner: row.identityId },
    });
    return { ok: true as const, job: toView(updated!) };
  });
}

/** The job's next run has already moved on. */
interface ClaimedRun {
  runId: string;
  scheduleId: string;
  identityId: string;
  keyId: string;
  tool: string;
  arguments: Record<string, unknown>;
  dueAt: Date;
}

/**
 * One transaction, `FOR UPDATE SKIP LOCKED`, and `next_run_at` is advanced before it commits, so a second
 * process never claims the same occurrence. Nothing runs inside it. The next time is computed from `now`, so a
 * job runs once however long Admin was down. A row whose schedule no longer parses is paused, never run.
 */
export async function claimDueSchedules(db: Db, now: Date, limit: number): Promise<ClaimedRun[]> {
  const unreadable: string[] = [];
  const runs = await db.transaction(async (tx) => {
    const due = await tx
      .select()
      .from(suiteMcpSchedules)
      .where(and(eq(suiteMcpSchedules.status, "active"), lte(suiteMcpSchedules.nextRunAt, now)))
      .orderBy(asc(suiteMcpSchedules.nextRunAt))
      .limit(limit)
      .for("update", { skipLocked: true });

    const claimed: ClaimedRun[] = [];
    for (const row of due) {
      const dueAt = row.nextRunAt!;
      const schedule = readSchedule(row.schedule);
      if (!schedule) {
        await tx
          .update(suiteMcpSchedules)
          .set({ status: "paused", nextRunAt: null, pausedReason: "invalid_schedule", updatedAt: now })
          .where(eq(suiteMcpSchedules.id, row.id));
        unreadable.push(row.identityId);
        continue;
      }
      const next = nextRunAt(schedule, now.getTime(), dueAt.getTime());
      await tx
        .update(suiteMcpSchedules)
        .set({
          status: next === null ? "completed" : "active",
          nextRunAt: next === null ? null : new Date(next),
          runCount: sql`${suiteMcpSchedules.runCount} + 1`,
          lastRunAt: now,
          updatedAt: now,
        })
        .where(eq(suiteMcpSchedules.id, row.id));
      const runId = newId("smr");
      await tx.insert(suiteMcpScheduleRuns).values({ id: runId, scheduleId: row.id, dueAt, startedAt: now });
      claimed.push({
        runId,
        scheduleId: row.id,
        identityId: row.identityId,
        keyId: row.keyId,
        tool: row.tool,
        arguments: row.arguments ?? {},
        dueAt,
      });
    }
    return claimed;
  });
  for (const identityId of unreadable) await tell(db, identityId, copy.scheduleUnreadable());
  return runs;
}

export type { RunResult };

/**
 * A run that found the access gone pauses the job (`access:<code>`), also a one-off the claim had already
 * completed, so the person can resume it. A job cancelled or paused while it ran stays so. A job that fails at
 * every run is one notice.
 */
export async function finishRun(
  db: Db,
  input: { runId: string; scheduleId: string; result: RunResult; finishedAt: Date },
): Promise<void> {
  const { result } = input;
  const news = await db.transaction(async (tx) => {
    await tx
      .update(suiteMcpScheduleRuns)
      .set({
        finishedAt: input.finishedAt,
        outcome: result.outcome,
        errorCode: result.errorCode,
        bytesIn: result.bytesIn,
        bytesOut: result.bytesOut,
        summary: result.summary,
      })
      .where(and(eq(suiteMcpScheduleRuns.id, input.runId), isNull(suiteMcpScheduleRuns.finishedAt)));
    const [job] = await tx.select().from(suiteMcpSchedules).where(eq(suiteMcpSchedules.id, input.scheduleId)).for("update");
    await tx
      .update(suiteMcpSchedules)
      .set({
        lastOutcome: result.outcome,
        lastErrorCode: result.errorCode,
        lastSummary: result.summary,
        updatedAt: input.finishedAt,
      })
      .where(eq(suiteMcpSchedules.id, input.scheduleId));
    const failed = job && worked(job.lastOutcome) && !worked(result.outcome) && job.status !== "cancelled" ? copy.scheduleFailed(repeats(job.schedule)) : null;
    if (!result.pauseCode) return failed && { to: job!.identityId, words: failed };
    const paused = await tx
      .update(suiteMcpSchedules)
      .set({ status: "paused", nextRunAt: null, pausedReason: `access:${result.pauseCode}` })
      .where(and(eq(suiteMcpSchedules.id, input.scheduleId), inArray(suiteMcpSchedules.status, ["active", "completed"])))
      .returning({ id: suiteMcpSchedules.id, identityId: suiteMcpSchedules.identityId });
    if (paused[0]) {
      await writeAudit(tx, {
        actorIdentityId: null,
        action: "suite_schedule.paused",
        entityType: ENTITY,
        entityId: input.scheduleId,
        after: { status: "paused", reason: `access:${result.pauseCode}`, owner: paused[0].identityId, runId: input.runId },
      });
      return { to: paused[0].identityId, words: copy.schedulePaused(repeats(job!.schedule)) };
    }
    return failed && { to: job!.identityId, words: failed };
  });
  if (news) await tell(db, news.to, news.words);
}

/**
 * Closed as `failed` / `interrupted`. Bookkeeping, never a retry: a write that may have reached a product is
 * not sent twice.
 */
export async function closeAbandonedRuns(db: Db, olderThan: Date, now: Date): Promise<number> {
  const news: Array<{ to: string; words: copy.Copy }> = [];
  const closed = await db.transaction(async (tx) => {
    const runs = await tx
      .update(suiteMcpScheduleRuns)
      .set({ finishedAt: now, outcome: "failed", errorCode: "interrupted" })
      .where(and(isNull(suiteMcpScheduleRuns.finishedAt), lt(suiteMcpScheduleRuns.startedAt, olderThan)))
      .returning({ scheduleId: suiteMcpScheduleRuns.scheduleId, startedAt: suiteMcpScheduleRuns.startedAt });
    for (const run of runs) {
      // The claim writes one instant as the run's start and the job's last run.
      const latest = and(eq(suiteMcpSchedules.id, run.scheduleId), eq(suiteMcpSchedules.lastRunAt, run.startedAt));
      const [job] = await tx.select().from(suiteMcpSchedules).where(latest).for("update");
      if (!job) continue;
      await tx
        .update(suiteMcpSchedules)
        .set({ lastOutcome: "failed", lastErrorCode: "interrupted", lastSummary: null, updatedAt: now })
        .where(eq(suiteMcpSchedules.id, job.id));
      if (worked(job.lastOutcome) && job.status !== "cancelled") news.push({ to: job.identityId, words: copy.scheduleFailed(repeats(job.schedule)) });
    }
    return runs.length;
  });
  for (const { to, words } of news) await tell(db, to, words);
  return closed;
}

import { and, asc, count, desc, eq, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { identities, suiteMcpScheduleRuns, suiteMcpSchedules, type SuiteMcpScheduleRow } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import {
  describeSchedule,
  MAX_SCHEDULES_PER_IDENTITY,
  nextRunAt,
  readSchedule,
  type Schedule,
  type ScheduledJobView,
} from "@/suite-mcp/schedule";
import type { RunResult } from "@/suite-mcp/runner";

/**
 * Scheduled `foxden` gateway calls: the rows. What a schedule means is
 * `suite-mcp/schedule.ts`; running one is `suite-mcp/runner.ts`. Everything
 * here takes `db` first and writes its audit row in the same transaction as
 * the act, like every other service in this tree.
 */

const ENTITY = "suite_schedule";

export function toView(row: SuiteMcpScheduleRow): ScheduledJobView {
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

export type CreateScheduleResult = { ok: true; job: ScheduledJobView } | { ok: false; code: "limit_reached" };

/**
 * Store a job. The per-identity cap is counted under a transaction-scoped
 * advisory lock on the identity, so two creates racing from two clients cannot
 * both take the 50th place.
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
      // The tool and when, never the arguments: this table is read by every admin for years.
      after: { tool: input.tool, schedule: describeSchedule(input.schedule), keyId: input.keyId },
    });
    return { ok: true as const, job: toView(row!) };
  });
}

/** Live first (active, paused), then the rest; newest first within each. */
const liveFirst = sql`case when ${suiteMcpSchedules.status} in ('active', 'paused') then 0 else 1 end`;

/** One person's jobs, for `foxden_list_scheduled`. */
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

/** Everyone's jobs (or one person's), for the console's list page. */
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

export type ScheduleAction = "cancel" | "pause" | "resume";

export type SetStatusResult =
  | { ok: true; job: ScheduledJobView }
  | { ok: false; code: "not_found" | "not_applicable"; status?: string };

const FROM: Record<ScheduleAction, ReadonlyArray<SuiteMcpScheduleRow["status"]>> = {
  cancel: ["active", "paused"],
  pause: ["active"],
  resume: ["paused"],
};

/**
 * Cancel, pause or resume one job. `ownerIdentityId` scopes it to that
 * person's own jobs (the gateway tool, a console member); omit it for an
 * owner's administrative path, which may act on anyone's.
 *
 * Resuming recomputes the next run from now, so a paused job never fires a
 * backlog; a one-off whose time passed while paused runs at the next tick.
 * `keyId` rebinds the job to the connection that resumed it: the person has
 * just proved they hold a live key, and the old one may be the reason it
 * paused.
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

/** A due occurrence the runner now owns: the job's next run has already moved on. */
export interface ClaimedRun {
  runId: string;
  scheduleId: string;
  identityId: string;
  keyId: string;
  tool: string;
  arguments: Record<string, unknown>;
  dueAt: Date;
}

/**
 * Claim up to `limit` due jobs and open a run row for each, in one
 * transaction: `FOR UPDATE SKIP LOCKED`, so a second Admin process skips rows
 * the first holds, and each claimed job's `next_run_at` is advanced (or the
 * one-off completed) before the transaction commits. Nothing runs inside it.
 *
 * The next time is computed from `now`, not from the missed one, so however
 * long Admin was down a job runs once for the gap. A row whose schedule no
 * longer parses is paused, never run.
 */
export async function claimDueSchedules(db: Db, now: Date, limit: number): Promise<ClaimedRun[]> {
  return db.transaction(async (tx) => {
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
}

export type { RunResult };

/**
 * Close a run and copy its outcome onto the job. A run that found the access
 * gone pauses the job (`access:<code>`), whether it was still active or a
 * one-off that the claim had already completed, so the person can resume it
 * once the access is back. A job cancelled or paused while it ran stays so.
 */
export async function finishRun(
  db: Db,
  input: { runId: string; scheduleId: string; result: RunResult; finishedAt: Date },
): Promise<void> {
  const { result } = input;
  await db.transaction(async (tx) => {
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
    await tx
      .update(suiteMcpSchedules)
      .set({
        lastOutcome: result.outcome,
        lastErrorCode: result.errorCode,
        lastSummary: result.summary,
        updatedAt: input.finishedAt,
      })
      .where(eq(suiteMcpSchedules.id, input.scheduleId));
    if (!result.pauseCode) return;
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
    }
  });
}

/**
 * Close runs a dead process left open, as `failed` / `interrupted`. The claim
 * already moved their job on, so this is bookkeeping, never a retry: a write
 * that may have reached a product is not sent twice.
 */
export async function closeAbandonedRuns(db: DbOrTx, olderThan: Date, now: Date): Promise<number> {
  const closed = await db
    .update(suiteMcpScheduleRuns)
    .set({ finishedAt: now, outcome: "failed", errorCode: "interrupted" })
    .where(and(isNull(suiteMcpScheduleRuns.finishedAt), lt(suiteMcpScheduleRuns.startedAt, olderThan)))
    .returning({ id: suiteMcpScheduleRuns.id });
  return closed.length;
}

/** One job's recent runs, newest first. */
export async function listRuns(db: DbOrTx, scheduleId: string, limit = 20) {
  return db
    .select()
    .from(suiteMcpScheduleRuns)
    .where(eq(suiteMcpScheduleRuns.scheduleId, scheduleId))
    .orderBy(desc(suiteMcpScheduleRuns.startedAt))
    .limit(limit);
}

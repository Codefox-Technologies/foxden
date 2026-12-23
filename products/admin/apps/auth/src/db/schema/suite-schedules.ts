import { bigint, check, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { identities } from "./identity";
import { mcpApiKeys } from "./mcp";

/**
 * **A job holds no powers.** Every run reads the person and the key live: the key not revoked, the person and
 * org active, then the gateway's ordinary path. A run that finds the access gone is refused, recorded and
 * pauses the job.
 * **Claiming advances the clock.** The runner selects due rows `FOR UPDATE SKIP LOCKED` and sets `next_run_at`
 * in that transaction, before anything runs. So two processes never run one occurrence twice, a missed run
 * runs once, and a process that dies leaves a run row to close, never a rerun.
 */
export const SUITE_SCHEDULE_STATUSES = ["active", "paused", "cancelled", "completed"] as const;
export const SUITE_RUN_OUTCOMES = ["succeeded", "failed", "refused"] as const;

export const suiteMcpSchedules = pgTable(
  "suite_mcp_schedules",
  {
    /** `sch_…` */
    id: text("id").primaryKey(),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    /** The `cfs_` key it was created (or last resumed) with. Revoking it pauses the job at its next run. */
    keyId: text("key_id")
      .notNull()
      .references(() => mcpApiKeys.id, { onDelete: "cascade" }),
    /** `foxden_shell`. An old job holds another name and runs nothing. */
    tool: text("tool").notNull(),
    arguments: jsonb("arguments").$type<Record<string, unknown>>().notNull().default({}),
    label: text("label"),
    schedule: jsonb("schedule").notNull(),
    status: text("status", { enum: SUITE_SCHEDULE_STATUSES }).notNull().default("active"),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    /** `owner`, or `access:<code>` when a run found the access gone. */
    pausedReason: text("paused_reason"),
    runCount: integer("run_count").notNull().default(0),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    lastOutcome: text("last_outcome", { enum: SUITE_RUN_OUTCOMES }),
    lastErrorCode: text("last_error_code"),
    /** At most 500 characters. Never the output itself. */
    lastSummary: text("last_summary"),
    cancelledBy: text("cancelled_by").references(() => identities.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("suite_mcp_schedules_due_idx").on(t.nextRunAt).where(sql`${t.status} = 'active'`),
    index("suite_mcp_schedules_identity_idx").on(t.identityId, t.createdAt),
    check("suite_mcp_schedules_status_ck", sql`${t.status} in ('active', 'paused', 'cancelled', 'completed')`),
    check("suite_mcp_schedules_active_next_ck", sql`${t.status} <> 'active' or ${t.nextRunAt} is not null`),
  ],
);

export const suiteMcpScheduleRuns = pgTable(
  "suite_mcp_schedule_runs",
  {
    /** `smr_…`; also the prefix of each audit row's request id (`smr_…:1`). */
    id: text("id").primaryKey(),
    scheduleId: text("schedule_id")
      .notNull()
      .references(() => suiteMcpSchedules.id, { onDelete: "cascade" }),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    outcome: text("outcome", { enum: SUITE_RUN_OUTCOMES }),
    errorCode: text("error_code"),
    bytesIn: bigint("bytes_in", { mode: "number" }).notNull().default(0),
    bytesOut: bigint("bytes_out", { mode: "number" }).notNull().default(0),
    summary: text("summary"),
  },
  (t) => [index("suite_mcp_schedule_runs_schedule_idx").on(t.scheduleId, t.startedAt)],
);

export type SuiteMcpScheduleRow = typeof suiteMcpSchedules.$inferSelect;

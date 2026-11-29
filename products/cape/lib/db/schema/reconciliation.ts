import { bigint, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { commands, executorLeases } from "./executor";

/** RN-8: one row per targeted lookup the reconciler made. `0010` is normative. */
export const reconciliationLookups = pgTable("reconciliation_lookups", {
  id: text("id").primaryKey(), // rlk_
  commandId: text("command_id").notNull().references(() => commands.id, { onDelete: "restrict" }),
  executorEpoch: integer("executor_epoch").notNull(),
  trigger: text("trigger").notNull(), // 'schedule' | 'inventory'
  step: integer("step"),
  lookupKind: text("lookup_kind").notNull(),
  result: text("result").notNull(), // 'found' | 'absent' | 'present-unchanged' | 'ambiguous' | 'error' | 'unsupported'
  knowledgeStateProduced: text("knowledge_state_produced").notNull(), // never 'never-executed'
  outcome: text("outcome").notNull(),
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  lookedAt: timestamp("looked_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("reconciliation_lookups_step_idx").on(t.commandId, t.step).where(sql`trigger = 'schedule'`),
  index("reconciliation_lookups_command_idx").on(t.commandId, t.lookedAt),
]);

/** FX-6/FX-7: what a takeover inventory saw, or why it failed. */
export const executorInventories = pgTable("executor_inventories", {
  id: text("id").primaryKey(), // inv_
  executorEpoch: integer("executor_epoch").notNull().references(() => executorLeases.epoch, { onDelete: "restrict" }),
  outcome: text("outcome").notNull().default("running"), // 'running' | 'completed' | 'failed'
  failureReason: text("failure_reason"),
  complete: jsonb("complete").$type<Record<string, boolean>>().notNull().default({}),
  pages: jsonb("pages").$type<Record<string, number>>().notNull().default({}),
  seen: jsonb("seen").$type<Record<string, unknown>>().notNull().default({}),
  inboxCut: bigint("inbox_cut", { mode: "bigint" }),
  commandsExamined: integer("commands_examined").notNull().default(0),
  commandsAccepted: integer("commands_accepted").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => [index("executor_inventories_epoch_idx").on(t.executorEpoch, t.startedAt)]);

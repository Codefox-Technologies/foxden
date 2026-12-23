import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { identities } from "./identity";
import { mcpApiKeys } from "./mcp";

export const WAITING_STATUSES = ["waiting", "running", "done", "failed", "declined"] as const;

export const suiteWaitingCalls = pgTable(
  "suite_waiting_calls",
  {
    /** `hld_…`; also the prefix of its call's request id in the log. */
    id: text("id").primaryKey(),
    identityId: text("identity_id").notNull().references(() => identities.id, { onDelete: "cascade" }),
    /** Disconnecting it ends what waits. */
    keyId: text("key_id").notNull().references(() => mcpApiKeys.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    does: text("does").notNull(),
    arguments: jsonb("arguments").$type<Record<string, unknown>>().notNull(),
    fingerprint: text("fingerprint").notNull(),
    status: text("status", { enum: WAITING_STATUSES }).notNull().default("waiting"),
    askedAt: timestamp("asked_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedBy: text("decided_by").references(() => identities.id, { onDelete: "set null" }),
    answer: text("answer"),
  },
  (t) => [
    uniqueIndex("suite_waiting_calls_open_uq").on(t.identityId, t.fingerprint).where(sql`${t.status} = 'waiting'`),
    index("suite_waiting_calls_person_idx").on(t.identityId, t.askedAt),
    check("suite_waiting_calls_status_ck", sql`${t.status} in ('waiting', 'running', 'done', 'failed', 'declined')`),
  ],
);

export type SuiteWaitingCallRow = typeof suiteWaitingCalls.$inferSelect;

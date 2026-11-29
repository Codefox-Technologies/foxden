import { sql } from "drizzle-orm";
import { bigint, customType, index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { interactions } from "./engine";
import { users } from "./auth";
import { numbers } from "./scope";
import { recordingSegments } from "./recordings";

/** A queue visit (`02` v4 §3.2) — SQL 0008 is normative. */
export const queueVisits = pgTable("queue_visits", {
  id: text("id").primaryKey(), // qvs_
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  interactionId: text("interaction_id").notNull(),
  enteredAt: timestamp("entered_at", { withTimezone: true }).notNull(),
  maxWaitSeconds: integer("max_wait_seconds").notNull(),
  graceSeconds: integer("grace_seconds").notNull().default(10),
  maxWaitSource: text("max_wait_source").notNull().default("default"), // 'default' | 'queue' | 'test-only-override'
  state: text("state").notNull().default("waiting"), // 'waiting' | 'left'
  exitReason: text("exit_reason"), // 'answered' | 'timed-out' | 'abandoned' | 'unknown' | 'rejected-empty' (0023)
  next: text("next"),
  exitedAt: timestamp("exited_at", { withTimezone: true }),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  redirectCommandId: text("redirect_command_id"),
  redirectAttempts: integer("redirect_attempts").notNull().default(0),
  lastRedirectAt: timestamp("last_redirect_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // 0012: several visits per interaction (TX-6 step 2, TX-7), at most one waiting.
  queueId: text("queue_id"),
  cause: text("cause").notNull().default("entry"), // 'entry' | 'transfer' | 'transfer-return' | 'rescue' (0018)
  orderingAt: timestamp("ordering_at", { withTimezone: true }),
  transferId: text("transfer_id"),
  // 0023 (plan 02 P0): T and S as the queue had them at entry (CV-2), and the wait with what it is worth (MP-5).
  slThresholdSeconds: integer("sl_threshold_seconds").notNull(),
  shortAbandonSeconds: integer("short_abandon_seconds").notNull(),
  waitMs: bigint("wait_ms", { mode: "number" }),
  waitCompleteness: text("wait_completeness"), // 'observed' | 'bounded' (an upper bound) | 'unknown'; NULL while waiting
  /** 0037: the lead's priority — Normal 0, High 50, Urgent 100. Offers order by it, then by the age the visit keeps. */
  priority: integer("priority").notNull().default(0),
}, t => [index("queue_visits_waiting_idx").on(t.state, t.enteredAt)]);

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

/** The caller's number for the worklist; the M1 stand-in for `pdr_` (SQL 0008, 0023). */
export const callerNumbers = pgTable("caller_numbers", {
  interactionId: text("interaction_id").primaryKey().references(() => interactions.id, { onDelete: "cascade" }),
  numberClass: text("number_class").notNull(), // 'presented' | 'withheld' | 'unrecognised' (0023)
  e164: text("e164"),
  // 0023: the interaction's scope and start, so a lookup never leaves its client, and PD-4's keyed hash (`lib/calls/number-key.ts`).
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  numberKey: bytea("number_key"),
});

/** The missed-call and voicemail worklist (`02` §4.11, `03` §1.7) — SQL 0009 is normative. */
export const worklistItems = pgTable("worklist_items", {
  id: text("id").primaryKey(), // wli_
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  interactionId: text("interaction_id").notNull().unique(),
  numberId: text("number_id").references(() => numbers.id, { onDelete: "set null" }),
  kind: text("kind").notNull(), // 'voicemail' | 'missed'
  reason: text("reason").notNull(), // 'closed-hours' | 'no-agents' | 'timed-out' | 'outage' | 'abandoned'
  segmentId: text("segment_id").references(() => recordingSegments.id, { onDelete: "restrict" }),
  state: text("state").notNull().default("open"), // 'open' | 'claimed' | 'done'
  claimedBy: text("claimed_by").references(() => users.id, { onDelete: "restrict" }),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  doneBy: text("done_by").references(() => users.id, { onDelete: "restrict" }),
  doneAt: timestamp("done_at", { withTimezone: true }),
  doneNote: text("done_note"),
  // 0033 (plan 03 P2): the outbound call that returned this item ("Call back").
  calledBackInteractionId: text("called_back_interaction_id").references(() => interactions.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [index("worklist_items_tenant_state_idx").on(t.tenantId, t.state, t.createdAt),
  // 0030: the items one user cleared, for the console's Today strip.
  index("worklist_items_done_by_idx").on(t.doneBy, t.doneAt).where(sql`done_by IS NOT NULL`)]);

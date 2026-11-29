import { bigint, boolean, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Reports (plan 02 P3) — SQL 0026 is normative. Projections only: written by
 * the worker's projector (`lib/reports/project.ts`), read by `/api/reports`.
 * Every `*_slot` / `slot_start` is a 15-minute UTC slot (BK-1); `queue_id` and
 * `number_id` are '' where there is none to name.
 */
const ts = (name: string) => timestamp(name, { withTimezone: true });
const big = (name: string) => bigint(name, { mode: "number" });

export const reportCursor = pgTable("report_cursor", {
  id: text("id").primaryKey(), // 'projector'
  logPosition: big("log_position").notNull().default(0),
  advancedAt: ts("advanced_at"),
  alertedAt: ts("alerted_at"), // the projector's last alert decision (0027: at most one a minute)
  dayZone: text("day_zone"), // 0042: the zone `report_days` are drawn in
});

export const reportDirty = pgTable("report_dirty", {
  interactionId: text("interaction_id").primaryKey(),
  sincePosition: big("since_position").notNull(),
  arrivedAt: ts("arrived_at").notNull(),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  nextAttemptAt: ts("next_attempt_at"), // 0027: a failing call backs off
  alertedAt: ts("alerted_at"),
  heldSince: ts("held_since"), // LF-3: the call's change touches a slot published more than 48 h before it arrived
  heldSlots: ts("held_slots").array(),
  release: boolean("release").notNull().default(false), // an explicit restatement run let the held change through
  quarantinedAt: ts("quarantined_at"),
  quarantineReason: text("quarantine_reason"),
});

export const reportSlots = pgTable("report_slots", {
  clientId: text("client_id").notNull(),
  slotStart: ts("slot_start").notNull(),
  tenantId: text("tenant_id").notNull(),
  stale: boolean("stale").notNull().default(true),
  staleSince: ts("stale_since"),
  version: integer("version").notNull().default(0),
  computedAt: ts("computed_at"),
  restatedAt: ts("restated_at"), // LF-2: a closed slot whose figures changed
  attempts: integer("attempts").notNull().default(0), // 0027: a slot that fails to recompute backs off
  nextAttemptAt: ts("next_attempt_at"),
  lastError: text("last_error"),
  alertedAt: ts("alerted_at"),
}, t => [primaryKey({ columns: [t.clientId, t.slotStart] })]);

export const reportVisitFacts = pgTable("report_visit_facts", {
  visitId: text("visit_id").primaryKey(),
  interactionId: text("interaction_id").notNull(),
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  queueId: text("queue_id").notNull(),
  numberId: text("number_id").notNull(),
  cause: text("cause").notNull(),
  slotStart: ts("slot_start").notNull(),
  enteredSlot: ts("entered_slot").notNull(),
  exitReason: text("exit_reason").notNull(),
  waitMs: big("wait_ms"),
  completeness: text("completeness").notNull().$type<"observed" | "bounded" | "unknown">(),
  slThresholdSeconds: integer("sl_threshold_s").notNull(),
  shortAbandonSeconds: integer("short_s").notNull(),
  class: text("class").notNull(),
  slMet: boolean("sl_met").notNull(),
});

export const reportContactFacts = pgTable("report_contact_facts", {
  interactionId: text("interaction_id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  numberId: text("number_id").notNull(),
  startSlot: ts("start_slot").notNull(),
  outOfHours: boolean("out_of_hours").notNull(),
  closeSlot: ts("close_slot"),
  outcome: text("outcome"),
  endCause: text("end_cause"),
  numberClass: text("number_class").notNull(),
  firstQueueId: text("first_queue_id"),
  served: boolean("served"),
  e2eWaitMs: big("e2e_wait_ms"),
  e2eCompleteness: text("e2e_completeness").$type<"observed" | "bounded" | "unknown">(),
});

export const reportWorklistFacts = pgTable("report_worklist_facts", {
  itemId: text("item_id").primaryKey(),
  interactionId: text("interaction_id").notNull(),
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  numberId: text("number_id").notNull(),
  kind: text("kind").notNull(),
  createdSlot: ts("created_slot").notNull(),
  doneSlot: ts("done_slot"),
  clearMs: big("clear_ms"),
});

export const reportVisitBuckets = pgTable("report_visit_buckets", {
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  queueId: text("queue_id").notNull(),
  numberId: text("number_id").notNull(),
  slotStart: ts("slot_start").notNull(),
  slThresholdSeconds: integer("sl_threshold_s").notNull(),
  shortAbandonSeconds: integer("short_s").notNull(),
  entered: integer("entered").notNull(),
  answered: integer("answered").notNull(),
  slMet: integer("sl_met").notNull(),
  abandoned: integer("abandoned").notNull(),
  short: integer("short_abandoned").notNull(),
  timedOut: integer("timed_out").notNull(),
  rejectedEmpty: integer("rejected_empty").notNull(),
  unknownExit: integer("unknown_exit").notNull(),
  failure: integer("failure").notNull(),
  sumWaitAnsweredMs: big("sum_wait_answered_ms").notNull(),
  answeredWaitN: integer("answered_wait_n").notNull(),
  answeredBoundedN: integer("answered_bounded_n").notNull(),
  slUncertainN: integer("sl_uncertain_n").notNull(),
  sumWaitAbandonedMs: big("sum_wait_abandoned_ms").notNull(),
  abandonedWaitN: integer("abandoned_wait_n").notNull(),
  abandonedBoundedN: integer("abandoned_bounded_n").notNull(),
  abandonedUncertainN: integer("abandoned_uncertain_n").notNull(),
  maxObservedWaitMs: big("max_observed_wait_ms"),
  maxBoundedWaitMs: big("max_bounded_wait_ms"),
  boundedN: integer("bounded_n").notNull(),
  unknownN: integer("unknown_n").notNull(),
}, t => [primaryKey({ columns: [t.clientId, t.queueId, t.numberId, t.slotStart, t.slThresholdSeconds, t.shortAbandonSeconds] })]);

export const reportArrivalBuckets = pgTable("report_arrival_buckets", {
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  numberId: text("number_id").notNull(),
  slotStart: ts("slot_start").notNull(),
  arrivals: integer("arrivals").notNull(),
  outOfHours: integer("out_of_hours").notNull(),
}, t => [primaryKey({ columns: [t.clientId, t.numberId, t.slotStart] })]);

export const reportContactBuckets = pgTable("report_contact_buckets", {
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  numberId: text("number_id").notNull(),
  slotStart: ts("slot_start").notNull(),
  outcome: text("outcome").notNull(),
  endCause: text("end_cause").notNull(),
  numberClass: text("number_class").notNull(),
  contacts: integer("contacts").notNull(),
}, t => [primaryKey({ columns: [t.clientId, t.numberId, t.slotStart, t.outcome, t.endCause, t.numberClass] })]);

export const reportWorklistBuckets = pgTable("report_worklist_buckets", {
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  numberId: text("number_id").notNull(),
  slotStart: ts("slot_start").notNull(),
  created: integer("created").notNull(),
  done: integer("done").notNull(),
  sumClearMs: big("sum_clear_ms").notNull(),
  maxClearMs: big("max_clear_ms"),
}, t => [primaryKey({ columns: [t.clientId, t.numberId, t.slotStart] })]);

export const reportFirstContactBuckets = pgTable("report_first_contact_buckets", {
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  queueId: text("queue_id").notNull(),
  numberId: text("number_id").notNull(),
  slotStart: ts("slot_start").notNull(),
  contacts: integer("contacts").notNull(),
  served: integer("served").notNull(),
  sumServedWaitMs: big("sum_served_wait_ms").notNull(),
  servedWaitN: integer("served_wait_n").notNull(),
  servedBoundedN: integer("served_bounded_n").notNull(),
  unknownN: integer("unknown_n").notNull(),
}, t => [primaryKey({ columns: [t.clientId, t.queueId, t.numberId, t.slotStart] })]);

/**
 * 0042: one row per (client, local day of the reporting zone) — its UTC bounds
 * and whether its rollup (`report_*_days`, the bucket tables' sums per
 * `day_start`, written in SQL by the projector) is the fold of its slots now.
 */
export const reportDays = pgTable("report_days", {
  clientId: text("client_id").notNull(),
  dayStart: ts("day_start").notNull(),
  tenantId: text("tenant_id").notNull(),
  dayEnd: ts("day_end").notNull(),
  zone: text("zone").notNull(),
  stale: boolean("stale").notNull().default(true),
  computedAt: ts("computed_at"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: ts("next_attempt_at"),
  lastError: text("last_error"),
}, t => [primaryKey({ columns: [t.clientId, t.dayStart] })]);

/**
 * 0045 (plan 02 P5, stage 4c): agent figures. One fact per (call, agent) — her part in the call — and one per item she
 * cleared; buckets per (client, agent, line, slot) and their daily rollup; and the wakes that derive a call again when
 * its wrap-up grace runs out. SQL 0045 is normative.
 */
export const reportAgentFacts = pgTable("report_agent_facts", {
  interactionId: text("interaction_id").notNull(),
  userId: text("user_id").notNull(),
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  numberId: text("number_id").notNull(),
  direction: text("direction").notNull(),
  connected: boolean("connected").notNull(),
  segments: integer("segments").notNull(),
  at: ts("at").notNull(),
  joinedAt: ts("joined_at"),
  leftAt: ts("left_at"),
  slotStart: ts("slot_start"),
  talkMs: big("talk_ms"),
  holdMs: big("hold_ms"),
  holds: jsonb("holds").$type<{ from: string; to: string }[]>().notNull().default([]),
  wrapMs: big("wrap_ms"),
  wrapSlot: ts("wrap_slot"),
  wrapInferred: boolean("wrap_inferred").notNull().default(false),
  outcome: text("outcome"),
}, t => [primaryKey({ columns: [t.interactionId, t.userId] })]);

export const reportClearedFacts = pgTable("report_cleared_facts", {
  itemId: text("item_id").primaryKey(),
  interactionId: text("interaction_id").notNull(),
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  numberId: text("number_id").notNull(),
  userId: text("user_id").notNull(),
  kind: text("kind").notNull(), // 'worklist' | 'callback'
  slotStart: ts("slot_start").notNull(),
});

export const reportAgentBuckets = pgTable("report_agent_buckets", {
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  userId: text("user_id").notNull(),
  numberId: text("number_id").notNull(),
  slotStart: ts("slot_start").notNull(),
  calls: integer("calls").notNull(),
  segments: integer("segments").notNull(),
  talkMs: big("talk_ms").notNull(),
  talkN: integer("talk_n").notNull(),
  unknownN: integer("unknown_n").notNull(),
  holdMs: big("hold_ms").notNull(),
  wrapMs: big("wrap_ms").notNull(),
  wrapN: integer("wrap_n").notNull(),
  wrapInferredN: integer("wrap_inferred_n").notNull(),
  cleared: integer("cleared").notNull(),
}, t => [primaryKey({ columns: [t.clientId, t.userId, t.numberId, t.slotStart] })]);

export const reportWakes = pgTable("report_wakes", {
  interactionId: text("interaction_id").primaryKey(),
  wakeAt: ts("wake_at").notNull(),
});

/** Stage 10 P2 (0064): one row per outbound attempt — the outbound report's facts (`lib/reports/outbound.ts`). */
export const reportAttemptFacts = pgTable("report_attempt_facts", {
  attemptId: text("attempt_id").primaryKey(),
  interactionId: text("interaction_id").notNull(),
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  userId: text("user_id").notNull(),
  campaignId: text("campaign_id").notNull(), // '' in no campaign
  listId: text("list_id").notNull(), // '' from no list
  numberId: text("number_id").notNull(),
  slotStart: ts("slot_start").notNull(), // the slot the dial was decided in
  placement: text("placement").notNull(),
  result: text("result"),
  dialled: boolean("dialled").notNull(),
  notDialled: boolean("not_dialled").notNull(),
  abandoned: boolean("abandoned").notNull().default(false), // 0074: answered with no agent there — a dial, not a connect
  connected: boolean("connected").notNull(),
  contact: boolean("contact").notNull(),
  talkMs: big("talk_ms"),
  holdMs: big("hold_ms"),
  disposition: text("disposition"),
  outcome: text("outcome").notNull(), // the set's label; '~' connected with no wrap-up; '' not connected
  refusal: text("refusal"),
});

export const reportAttemptBuckets = pgTable("report_attempt_buckets", {
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  userId: text("user_id").notNull(),
  campaignId: text("campaign_id").notNull(),
  outcome: text("outcome").notNull(),
  slotStart: ts("slot_start").notNull(),
  dials: integer("dials").notNull(),
  unknownPlacement: integer("unknown_placement").notNull(),
  notDialled: integer("not_dialled").notNull(),
  connects: integer("connects").notNull(),
  contacts: integer("contacts").notNull(),
  abandoned: integer("abandoned").notNull().default(0), // 0074
  talkMs: big("talk_ms").notNull(),
  talkN: integer("talk_n").notNull(),
  talkUnknownN: integer("talk_unknown_n").notNull(),
  contactTalkMs: big("contact_talk_ms").notNull(),
  contactTalkN: integer("contact_talk_n").notNull(),
  holdMs: big("hold_ms").notNull(),
  busy: integer("busy").notNull(),
  noAnswer: integer("no_answer").notNull(),
  invalid: integer("invalid").notNull(),
  failed: integer("failed").notNull(),
  cancelled: integer("cancelled").notNull(),
  open: integer("open").notNull(),
}, t => [primaryKey({ columns: [t.clientId, t.userId, t.campaignId, t.outcome, t.slotStart] })]);

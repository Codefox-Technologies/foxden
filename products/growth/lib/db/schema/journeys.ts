import { sql } from "drizzle-orm";
import { bigint, boolean, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import type { JourneyDefinition } from "@/lib/journeys/definition";
import type { EmailDocument } from "@/lib/design/document";
import { users } from "./auth";
import { topics } from "./audience";
import { campaigns } from "./campaigns";

// Mirrors the journeys' migrations: change both together.

export type JourneyState = "draft" | "live" | "paused" | "archived";
export type JourneyPauseReason = "person" | "bounces" | "complaints" | "provider" | "domain" | "mail_off" | "blocked";
export type VersionState = "draft" | "waiting" | "live" | "retired";
export type AskKind = "start" | "publish";
export type EnrolmentState = "held" | "active" | "done" | "left";
export type ExitReason =
  | "finished"
  | "not_mailable"
  | "erased"
  | "exit_rule"
  | "goal"
  | "stopped_matching"
  | "removed"
  | "left_out"
  | "journey_archived"
  | "matched_before_start";
/** A split's path is `lane_a` or `lane_b`; an action's outcome `done`, `unchanged` or `queued`. */
export type StepRunOutcome = "sent" | "skipped" | "failed" | "waited" | "yes" | "no" | "ended" | "lane_a" | "lane_b" | "done" | "unchanged" | "queued";
export type StepKindName = "email" | "wait" | "branch" | "end" | "split" | "tag" | "topic_off" | "topic_on" | "field" | "notify" | "fennec_task" | "webhook" | "wait_for" | "outreach";

export const journeys = pgTable(
  "journeys",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    state: text("state").notNull().default("draft").$type<JourneyState>(),
    liveVersionId: text("live_version_id"),
    draftVersionId: text("draft_version_id"),
    topicId: text("topic_id").references(() => topics.id),
    pauseReason: text("pause_reason").$type<JourneyPauseReason>(),
    pauseDetail: text("pause_detail"),
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    pausedBy: text("paused_by").references(() => users.id, { onDelete: "set null" }),
    watchFrom: timestamp("watch_from", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    startedBy: text("started_by").references(() => users.id, { onDelete: "set null" }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: text("archived_by").references(() => users.id, { onDelete: "set null" }),
    scanFrom: timestamp("scan_from", { withTimezone: true }),
    nextScanAt: timestamp("next_scan_at", { withTimezone: true }),
    datesThrough: date("dates_through", { mode: "string" }),
    nextCheckAt: timestamp("next_check_at", { withTimezone: true }),
    cohortPending: boolean("cohort_pending").notNull().default(false),
    /** The live version's goal or exit reads activity, so its people are woken by it. */
    readsActivity: boolean("reads_activity").notNull().default(false),
    cohortCap: integer("cohort_cap"),
    heldToldOn: date("held_told_on", { mode: "string" }),
    scannedAt: timestamp("scanned_at", { withTimezone: true }),
    stallToldAt: timestamp("stall_told_at", { withTimezone: true }),
    preparedByAgent: boolean("prepared_by_agent").notNull().default(false),
    /** The live version a forgotten author's quote was taken out of: no resume until another is published. */
    quoteHeldVersion: text("quote_held_version"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("journeys_list_idx").on(t.updatedAt.desc(), t.id.desc()),
    index("journeys_scan_idx").on(t.nextScanAt).where(sql`state = 'live'`),
    index("journeys_check_idx").on(t.nextCheckAt).where(sql`state IN ('live', 'paused')`),
    index("journeys_topic_idx").on(t.topicId).where(sql`state <> 'archived'`),
  ],
);

export const journeyVersions = pgTable(
  "journey_versions",
  {
    id: text("id").primaryKey(),
    journeyId: text("journey_id")
      .notNull()
      .references(() => journeys.id),
    number: integer("number").notNull(),
    state: text("state").notNull().$type<VersionState>(),
    definition: jsonb("definition").$type<JourneyDefinition>().notNull(),
    topicId: text("topic_id").references(() => topics.id),
    revision: integer("revision").notNull().default(1),
    askKind: text("ask_kind").$type<AskKind>(),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    askMove: boolean("ask_move"),
    sentBackBy: text("sent_back_by").references(() => users.id, { onDelete: "set null" }),
    sentBackAt: timestamp("sent_back_at", { withTimezone: true }),
    sentBackReason: text("sent_back_reason"),
    publishedBy: text("published_by").references(() => users.id, { onDelete: "set null" }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    approvedBy: text("approved_by").references(() => users.id, { onDelete: "set null" }),
    releasedByAgent: boolean("released_by_agent").notNull().default(false),
    entrants: integer("entrants"),
    moved: integer("moved"),
    stayed: integer("stayed"),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Keyed by step id then language: what its carriers send. Null on a version with none ready. */
    frozenTranslations: jsonb("frozen_translations").$type<Record<string, Record<string, { subject: string; document: EmailDocument }>>>(),
  },
  (t) => [
    unique("journey_versions_number_key").on(t.journeyId, t.number),
    uniqueIndex("journey_versions_one_draft").on(t.journeyId).where(sql`state IN ('draft', 'waiting')`),
    uniqueIndex("journey_versions_one_live").on(t.journeyId).where(sql`state = 'live'`),
    index("journey_versions_waiting_idx").on(t.askedAt).where(sql`state = 'waiting'`),
  ],
);

export const journeyEnrolments = pgTable(
  "journey_enrolments",
  {
    id: text("id").primaryKey(),
    journeyId: text("journey_id")
      .notNull()
      .references(() => journeys.id),
    versionId: text("version_id")
      .notNull()
      .references(() => journeyVersions.id),
    contactId: text("contact_id").notNull(),
    round: integer("round").notNull(),
    entryKey: text("entry_key").notNull(),
    cohort: boolean("cohort").notNull().default(false),
    enteredAt: timestamp("entered_at", { withTimezone: true }).notNull().defaultNow(),
    activeAt: timestamp("active_at", { withTimezone: true }),
    state: text("state").notNull().$type<EnrolmentState>(),
    stepId: text("step_id"),
    stepAt: timestamp("step_at", { withTimezone: true }),
    waitingOn: text("waiting_on").$type<"time" | "send" | "activity">(),
    /** A person waiting on time whom what they did woke early: when their wait ends. */
    resumeAt: timestamp("resume_at", { withTimezone: true }),
    carrierId: text("carrier_id").references(() => campaigns.id),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    exitReason: text("exit_reason").$type<ExitReason>(),
    exitDetail: text("exit_detail"),
    goalMetAt: timestamp("goal_met_at", { withTimezone: true }),
    unmatchedAt: timestamp("unmatched_at", { withTimezone: true }),
    letInBy: text("let_in_by").references(() => users.id, { onDelete: "set null" }),
    endedBy: text("ended_by").references(() => users.id, { onDelete: "set null" }),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    /** Held because a tool's change brought them, not the daily limit. */
    heldByTool: boolean("held_by_tool").notNull().default(false),
  },
  (t) => [
    unique("journey_enrolments_entry_key").on(t.journeyId, t.entryKey),
    uniqueIndex("journey_enrolments_one_live").on(t.journeyId, t.contactId).where(sql`ended_at IS NULL`),
    index("journey_enrolments_due_idx").on(t.nextRunAt).where(sql`state = 'active'`),
    index("journey_enrolments_where_idx").on(t.journeyId, t.state, t.stepId),
    index("journey_enrolments_contact_idx").on(t.contactId, t.journeyId, t.enteredAt.desc()),
    index("journey_enrolments_entered_idx").on(t.journeyId, t.enteredAt),
  ],
);

export const journeyStepRuns = pgTable(
  "journey_step_runs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    enrolmentId: text("enrolment_id")
      .notNull()
      .references(() => journeyEnrolments.id),
    journeyId: text("journey_id")
      .notNull()
      .references(() => journeys.id),
    versionId: text("version_id")
      .notNull()
      .references(() => journeyVersions.id),
    stepId: text("step_id").notNull(),
    kind: text("kind").notNull().$type<StepKindName>(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    outcome: text("outcome").$type<StepRunOutcome>(),
    carrierId: text("carrier_id").references(() => campaigns.id),
    detail: text("detail"),
  },
  (t) => [
    unique("journey_step_runs_once").on(t.enrolmentId, t.stepId),
    index("journey_step_runs_step_idx").on(t.journeyId, t.stepId, t.outcome),
    index("journey_step_runs_started_idx").on(t.journeyId, t.startedAt),
    index("journey_step_runs_started_at_idx").on(t.startedAt),
    index("journey_step_runs_carrier_idx").on(t.carrierId).where(sql`carrier_id IS NOT NULL`),
  ],
);

export const fennecStageNames = pgTable(
  "fennec_stage_names",
  {
    kind: text("kind").notNull().$type<"pipeline" | "deal_stage" | "lead_stage">(),
    /** Or a lead stage's key. */
    id: text("id").notNull(),
    pipelineId: text("pipeline_id"),
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    won: boolean("won").notNull().default(false),
    lost: boolean("lost").notNull().default(false),
    archived: boolean("archived").notNull().default(false),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
    /** Fennec no longer lists it; its name is kept so what named it still reads. */
    goneAt: timestamp("gone_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.kind, t.id] })],
);

/** At a moment Growth had not seen. */
export const fennecDealStageEntries = pgTable(
  "fennec_deal_stage_entries",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id").notNull(),
    pipelineId: text("pipeline_id"),
    stageId: text("stage_id").notNull(),
    enteredAt: timestamp("entered_at", { withTimezone: true }).notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("fennec_deal_stage_entries_once").on(t.dealId, t.stageId, t.enteredAt),
    index("fennec_deal_stage_entries_scan_idx").on(t.stageId, t.seenAt),
    index("fennec_deal_stage_entries_seen_idx").on(t.seenAt),
  ],
);

/** One per person per pass. */
export const journeyFennecTasks = pgTable(
  "journey_fennec_tasks",
  {
    id: text("id").primaryKey(),
    journeyId: text("journey_id")
      .notNull()
      .references(() => journeys.id),
    versionId: text("version_id")
      .notNull()
      .references(() => journeyVersions.id),
    stepId: text("step_id").notNull(),
    enrolmentId: text("enrolment_id")
      .notNull()
      .references(() => journeyEnrolments.id),
    contactId: text("contact_id").notNull(),
    fennecContactId: text("fennec_contact_id").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    dueBusinessDays: integer("due_business_days").notNull(),
    assignEmail: text("assign_email"),
    state: text("state").notNull().$type<"queued" | "sent" | "skipped" | "failed">(),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    queuedAt: timestamp("queued_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (t) => [
    unique("journey_fennec_tasks_once").on(t.enrolmentId, t.stepId),
    index("journey_fennec_tasks_queued_idx").on(t.queuedAt).where(sql`state = 'queued'`),
    index("journey_fennec_tasks_step_idx").on(t.journeyId, t.stepId),
  ],
);

export type StepTranslationState = "draft" | "ready";

/** A draft until a person marks it ready. */
export const journeyStepTranslations = pgTable(
  "journey_step_translations",
  {
    id: text("id").primaryKey(),
    journeyVersionId: text("journey_version_id")
      .notNull()
      .references(() => journeyVersions.id, { onDelete: "cascade" }),
    stepId: text("step_id").notNull(),
    language: text("language").notNull(),
    subject: text("subject").notNull().default(""),
    document: jsonb("document").$type<EmailDocument>().notNull(),
    state: text("state").$type<StepTranslationState>().notNull().default("draft"),
    readiedBy: text("readied_by").references(() => users.id, { onDelete: "set null" }),
    readiedAt: timestamp("readied_at", { withTimezone: true }),
    madeBy: text("made_by").references(() => users.id, { onDelete: "set null" }),
    madeByTool: boolean("made_by_tool").notNull().default(false),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedByTool: boolean("updated_by_tool").notNull().default(false),
    /** Older when the step's subject and email change after a person marked it ready. */
    baseVersion: text("base_version"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("journey_step_translations_language_key").on(t.journeyVersionId, t.stepId, t.language)],
);

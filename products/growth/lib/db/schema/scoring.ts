import { sql } from "drizzle-orm";
import { bigint, boolean, date, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import type { ScoreModel } from "@/lib/scoring/model";
import { contacts, consentEvents } from "./audience";
import { users } from "./auth";
import { emailEvents } from "./campaigns";
import { pampasSurveyAnswers, surveyAnswers } from "./feedback";
import { formSignups } from "./forms";
import { guideRequests } from "./guides";
import { outreachEvents, outreachMessages } from "./outbound";
import { siteVisits } from "./revenue";

/** Mirrors the scoring migrations: change both together. Its columns on journeys' tables stay in journeys' file. */

export type ActivityKind =
  | "email_open"
  | "email_click"
  | "signup"
  | "form_answer"
  | "guide"
  | "survey_answer"
  | "unsubscribed"
  | "page_view"
  | "site_event"
  | "points"
  | "outreach_reply"
  | "outreach_click";
export type ActivitySource = "growth" | "site";

/** Kept as long as the row it came from (each reference cascades), at most 25 months. */
export const contactActivity = pgTable(
  "contact_activity",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().$type<ActivityKind>(),
    source: text("source").notNull().default("growth").$type<ActivitySource>(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
    /** False when back-filled: it gives points, and never starts or wakes a journey. */
    live: boolean("live").notNull(),
    objectId: text("object_id"),
    key: text("key"),
    value: text("value"),
    detail: jsonb("detail").$type<Record<string, string | number | boolean | null>>().notNull().default({}),
    origin: text("origin").notNull(),
    emailEventId: bigint("email_event_id", { mode: "number" }).references(() => emailEvents.id, { onDelete: "cascade" }),
    signupId: text("signup_id").references(() => formSignups.id, { onDelete: "cascade" }),
    guideRequestId: text("guide_request_id").references(() => guideRequests.id, { onDelete: "cascade" }),
    surveyAnswerId: text("survey_answer_id").references(() => surveyAnswers.id, { onDelete: "cascade" }),
    pampasAnswerId: text("pampas_answer_id").references(() => pampasSurveyAnswers.id, { onDelete: "cascade" }),
    consentEventId: text("consent_event_id").references(() => consentEvents.id, { onDelete: "cascade" }),
    visitId: bigint("visit_id", { mode: "number" }).references(() => siteVisits.id, { onDelete: "cascade" }),
    outreachMessageId: text("outreach_message_id").references(() => outreachMessages.id, { onDelete: "cascade" }),
    outreachEventId: bigint("outreach_event_id", { mode: "number" }).references(() => outreachEvents.id, { onDelete: "cascade" }),
  },
  (t) => [
    unique("contact_activity_origin_key").on(t.origin),
    index("contact_activity_contact_idx").on(t.contactId, t.at.desc()),
    index("contact_activity_live_idx").on(t.kind, t.seenAt, t.id).where(sql`live`),
    index("contact_activity_seen_idx").on(t.seenAt, t.id),
    index("contact_activity_at_idx").on(t.at, t.id),
    index("contact_activity_email_event_idx").on(t.emailEventId).where(sql`email_event_id IS NOT NULL`),
    index("contact_activity_signup_idx").on(t.signupId).where(sql`signup_id IS NOT NULL`),
    index("contact_activity_guide_request_idx").on(t.guideRequestId).where(sql`guide_request_id IS NOT NULL`),
    index("contact_activity_survey_answer_idx").on(t.surveyAnswerId).where(sql`survey_answer_id IS NOT NULL`),
    index("contact_activity_pampas_answer_idx").on(t.pampasAnswerId).where(sql`pampas_answer_id IS NOT NULL`),
    index("contact_activity_consent_event_idx").on(t.consentEventId).where(sql`consent_event_id IS NOT NULL`),
    index("contact_activity_visit_idx").on(t.visitId).where(sql`visit_id IS NOT NULL`),
    index("contact_activity_outreach_message_idx").on(t.outreachMessageId).where(sql`outreach_message_id IS NOT NULL`),
    index("contact_activity_outreach_event_idx").on(t.outreachEventId).where(sql`outreach_event_id IS NOT NULL`),
  ],
);

export type ActivityCursorName = "email_events" | "signups" | "guide_requests" | "guide_downloads" | "survey_answers" | "unsubscribes" | "scoring" | "outreach_score_reasons";

/** The last row's time and its id, read back exactly. */
export const activityCursors = pgTable("activity_cursors", {
  name: text("name").primaryKey().$type<ActivityCursorName>(),
  at: timestamp("at", { withTimezone: true, mode: "string" }),
  seq: text("seq"),
});

export type ScoreModelState = "draft" | "live" | "old";
export interface ScoringProgress {
  phase: "backfill" | "award" | "recompute";
  days: number;
  done: number;
  total: number;
  started_at: string;
}

/** A published version never changes. */
export const scoreModels = pgTable(
  "score_models",
  {
    id: text("id").primaryKey(),
    version: integer("version").notNull(),
    state: text("state").notNull().$type<ScoreModelState>(),
    model: jsonb("model").$type<ScoreModel>().notNull(),
    fingerprint: text("fingerprint").notNull(),
    revision: integer("revision").notNull().default(1),
    rescoreDays: integer("rescore_days"),
    clear: boolean("clear").notNull().default(false),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    publishedBy: text("published_by").references(() => users.id, { onDelete: "set null" }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    sentBackNote: text("sent_back_note"),
    progress: jsonb("progress").$type<ScoringProgress>(),
  },
  (t) => [
    unique("score_models_version_key").on(t.version),
    uniqueIndex("score_models_one_draft").on(t.state).where(sql`state = 'draft'`),
    uniqueIndex("score_models_one_live").on(t.state).where(sql`state = 'live'`),
    index("score_models_waiting_idx").on(t.askedAt).where(sql`asked_at IS NOT NULL`),
  ],
);

export const activityOverflow = pgTable(
  "activity_overflow",
  {
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    n: integer("n").notNull(),
  },
  (t) => [primaryKey({ columns: [t.contactId, t.day] })],
);

/** Not social's `RepeatEvery`, in the same schema. */
export type PointsEvery = "once" | "once_per_object" | "day" | "time";

/** Gone with its activity. */
export const pointAwards = pgTable(
  "point_awards",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    activityId: bigint("activity_id", { mode: "number" })
      .notNull()
      .references(() => contactActivity.id, { onDelete: "cascade" }),
    modelVersion: integer("model_version").notNull(),
    ruleId: text("rule_id"),
    every: text("every").$type<PointsEvery>(),
    objectKey: text("object_key"),
    groupId: text("group_id"),
    points: integer("points").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    day: date("day").notNull(),
    byUser: text("by_user").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    uniqueIndex("point_awards_rule_activity").on(t.ruleId, t.activityId).where(sql`rule_id IS NOT NULL`),
    uniqueIndex("point_awards_once").on(t.ruleId, t.contactId).where(sql`every = 'once'`),
    uniqueIndex("point_awards_once_object").on(t.ruleId, t.contactId, t.objectKey).where(sql`every = 'once_per_object'`),
    uniqueIndex("point_awards_daily").on(t.ruleId, t.contactId, t.day).where(sql`every = 'day'`),
    index("point_awards_contact_idx").on(t.contactId, t.at.desc()),
    index("point_awards_rule_idx").on(t.ruleId, t.at).where(sql`rule_id IS NOT NULL`),
    index("point_awards_activity_idx").on(t.activityId),
    index("point_awards_at_idx").on(t.at),
  ],
);

/**
 * The same columns and unique indexes as point_awards, written only inside the preview's own transaction, which rolls
 * back.
 */
export const scorePreviewAwards = pgTable(
  "score_preview_awards",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    contactId: text("contact_id").notNull(),
    activityId: bigint("activity_id", { mode: "number" }).notNull(),
    modelVersion: integer("model_version").notNull(),
    ruleId: text("rule_id"),
    every: text("every").$type<PointsEvery>(),
    objectKey: text("object_key"),
    groupId: text("group_id"),
    points: integer("points").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    day: date("day").notNull(),
  },
  (t) => [
    uniqueIndex("score_preview_awards_rule_activity").on(t.ruleId, t.activityId).where(sql`rule_id IS NOT NULL`),
    uniqueIndex("score_preview_awards_once").on(t.ruleId, t.contactId).where(sql`every = 'once'`),
    uniqueIndex("score_preview_awards_once_object").on(t.ruleId, t.contactId, t.objectKey).where(sql`every = 'once_per_object'`),
    uniqueIndex("score_preview_awards_daily").on(t.ruleId, t.contactId, t.day).where(sql`every = 'day'`),
    index("score_preview_awards_contact_idx").on(t.contactId, t.at),
  ],
);

/** Never kept, as the awards. */
export const scorePreviewScores = pgTable(
  "score_preview_scores",
  {
    contactId: text("contact_id").notNull(),
    scoreKey: text("score_key").notNull(),
    value: numeric("value").notNull(),
    band: text("band"),
  },
  (t) => [primaryKey({ columns: [t.contactId, t.scoreKey] })],
);

/** `main`, or an interest group's id; no row is 0. */
export const contactScores = pgTable(
  "contact_scores",
  {
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    scoreKey: text("score_key").notNull(),
    value: numeric("value", { precision: 14, scale: 4, mode: "number" }).notNull(),
    asOf: timestamp("as_of", { withTimezone: true }).notNull(),
    band: text("band"),
    bandSince: timestamp("band_since", { withTimezone: true }),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull(),
    modelVersion: integer("model_version").notNull(),
    fennecSent: integer("fennec_sent"),
    fennecBand: text("fennec_band"),
    fennecSentAt: timestamp("fennec_sent_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.contactId, t.scoreKey] }),
    index("contact_scores_rank_idx").on(t.scoreKey, t.value.desc(), t.contactId),
    index("contact_scores_band_idx").on(t.scoreKey, t.band).where(sql`band IS NOT NULL`),
    index("contact_scores_fennec_idx").on(t.changedAt).where(sql`score_key = 'main'`),
  ],
);

/** A quiet one never starts a journey. */
export const scoreCrossings = pgTable(
  "score_crossings",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    scoreKey: text("score_key").notNull(),
    thresholdId: text("threshold_id").notNull(),
    direction: text("direction").notNull().$type<"up" | "down">(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    quiet: boolean("quiet").notNull(),
    modelVersion: integer("model_version").notNull(),
    /** Made by points a tool added: a journey holds who it brings in while the hold is on. */
    byTool: boolean("by_tool").notNull().default(false),
  },
  (t) => [
    index("score_crossings_scan_idx").on(t.thresholdId, t.direction, t.at, t.id).where(sql`NOT quiet`),
    index("score_crossings_contact_idx").on(t.contactId, t.at.desc()),
    index("score_crossings_at_idx").on(t.at),
  ],
);

export const scoreDirty = pgTable("score_dirty", {
  contactId: text("contact_id")
    .primaryKey()
    .references(() => contacts.id, { onDelete: "cascade" }),
});

export const scoreObjections = pgTable("score_objections", {
  contactId: text("contact_id")
    .primaryKey()
    .references(() => contacts.id, { onDelete: "cascade" }),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  how: text("how").notNull().$type<"person" | "manager">(),
  by: text("by").references(() => users.id, { onDelete: "set null" }),
});

/** By Fennec's contact id only, so an erased person leaves no row naming them. */
export const fennecScoreClears = pgTable("fennec_score_clears", {
  fennecContactId: text("fennec_contact_id").primaryKey(),
  queuedAt: timestamp("queued_at", { withTimezone: true }).notNull().defaultNow(),
});

export const fennecCompanies = pgTable("fennec_companies", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  websiteHost: text("website_host"),
  vertical: text("vertical"),
  companySize: text("company_size"),
  location: text("location"),
  isTest: boolean("is_test").notNull().default(false),
  url: text("url").notNull(),
  fennecUpdatedAt: timestamp("fennec_updated_at", { withTimezone: true }).notNull(),
  seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
  goneAt: timestamp("gone_at", { withTimezone: true }),
});

export const scorePreviews = pgTable("score_previews", {
  fingerprint: text("fingerprint").primaryKey(),
  madeAt: timestamp("made_at", { withTimezone: true }).notNull(),
  answer: jsonb("answer").$type<Record<string, unknown>>().notNull(),
});

import { boolean, date, integer, pgTable, primaryKey, smallint, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Phase 3's tables for watching and notice settings (design §9, 0033_notices): what
 * each person watches, their notice settings, an organisation's defaults and the digests sent. Mirrors
 * 0033's columns (lib/db/schema.int.test.ts holds the two together); its constraints live there only.
 */

/** A page watched alone, with everything inside it, or an explicit Stop watching that wins over a later edit. */
export type WatchMode = "page" | "branch" | "stopped";
/** Whether its person chose it (Watch, Stop watching) or it came from writing the page. */
export type WatchHow = "chosen" | "authored";
export type DigestSchedule = "daily" | "weekdays" | "off";
/** A mention made by an AI: like any mention, or in the digest. */
export type AiMentions = "mention" | "digest";
/** How often a person is told what waits for them to review (0082). */
export type WaitingEvery = "daily" | "weekly" | "off";

export const watches = pgTable(
  "watches",
  {
    organisationId: text("organisation_id").notNull(),
    userId: text("user_id").notNull(),
    pageId: text("page_id").notNull(),
    mode: text("mode").notNull().$type<WatchMode>(),
    how: text("how").notNull().$type<WatchHow>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.userId, t.pageId] })],
);

export const spaceWatches = pgTable(
  "space_watches",
  {
    organisationId: text("organisation_id").notNull(),
    userId: text("user_id").notNull(),
    spaceId: text("space_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.userId, t.spaceId] })],
);

/** A person's notice settings; no row is every default (a daily digest at their organisation's hour and zone). */
export const noticeSettings = pgTable(
  "notice_settings",
  {
    organisationId: text("organisation_id").notNull(),
    userId: text("user_id").notNull(),
    digest: text("digest").notNull().default("daily").$type<DigestSchedule>(),
    /** NULL: their organisation's hour. */
    digestHour: smallint("digest_hour"),
    /** NULL: their organisation's zone. */
    timeZone: text("time_zone"),
    watchOwn: boolean("watch_own").notNull().default(true),
    aiMentions: text("ai_mentions").notNull().default("mention").$type<AiMentions>(),
    /** NULL: their organisation's (0082). */
    waitingEvery: text("waiting_every").$type<WaitingEvery>(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.userId] })],
);

/** An organisation's digest hour and zone, an admin's to set; NULL is the operator's. */
export const noticeDefaults = pgTable("notice_defaults", {
  organisationId: text("organisation_id").primaryKey(),
  digestHour: smallint("digest_hour"),
  timeZone: text("time_zone"),
  /** NULL: weekly (0082). */
  waitingEvery: text("waiting_every").$type<WaitingEvery>(),
  /** NULL: 7 days (0082). */
  waitingOverdueDays: smallint("waiting_overdue_days"),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** An organisation's default for one topic, in place of §9's. */
export const noticeDefaultChoices = pgTable(
  "notice_default_choices",
  {
    organisationId: text("organisation_id").notNull(),
    topic: text("topic").notNull(),
    inbox: boolean("inbox").notNull(),
    emailWhen: text("email_when").notNull().$type<"now" | "digest" | "off">(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.topic] })],
);

/** One digest per person per local date: the lane's key. */
export const digests = pgTable(
  "digests",
  {
    organisationId: text("organisation_id").notNull(),
    userId: text("user_id").notNull(),
    localDate: date("local_date").notNull(),
    entries: integer("entries").notNull(),
    state: text("state").notNull().default("waiting").$type<"waiting" | "sent" | "empty">(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.userId, t.localDate] })],
);

/** Each person's summary of what waits for them (0082): the last period considered, and when to look again. */
export const waitingSummaries = pgTable(
  "waiting_summaries",
  {
    organisationId: text("organisation_id").notNull(),
    userId: text("user_id").notNull(),
    period: date("period"),
    items: integer("items").notNull().default(0),
    toldAt: timestamp("told_at", { withTimezone: true }),
    nextAt: timestamp("next_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.userId] })],
);

import { boolean, date, integer, pgTable, primaryKey, smallint, text, timestamp } from "drizzle-orm/pg-core";

/** Mirrors 0033's columns, less what 0105 took out; the constraints live in the SQL. */

/** A page watched alone, with everything inside it, or an explicit Stop watching that wins over a later edit. */
export type WatchMode = "page" | "branch" | "stopped";
/** Whether its person chose it (Watch, Stop watching) or it came from writing the page. */
export type WatchHow = "chosen" | "authored";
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

/** A person's notice settings; no row is every default (watching what they write, their organisation's summary). */
export const noticeSettings = pgTable(
  "notice_settings",
  {
    organisationId: text("organisation_id").notNull(),
    userId: text("user_id").notNull(),
    watchOwn: boolean("watch_own").notNull().default(true),
    /** NULL: their organisation's (0082). */
    waitingEvery: text("waiting_every").$type<WaitingEvery>(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.userId] })],
);

/** An organisation's time zone and what waits for review, an admin's to set; NULL is the operator's. */
export const noticeDefaults = pgTable("notice_defaults", {
  organisationId: text("organisation_id").primaryKey(),
  timeZone: text("time_zone"),
  /** NULL: weekly (0082). */
  waitingEvery: text("waiting_every").$type<WaitingEvery>(),
  /** NULL: 7 days (0082). */
  waitingOverdueDays: smallint("waiting_overdue_days"),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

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

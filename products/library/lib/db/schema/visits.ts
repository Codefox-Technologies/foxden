import { integer, pgTable, primaryKey, real, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Visits (design §11.5, §11.6, 0024_visits): each visit, the items and parts (a PDF's
 * pages, an artifact's or a doc's sections) it read, and the questions visitors send. Mirrors 0024's
 * columns, and 0045's (lib/db/schema.int.test.ts holds the two together); their constraints live there only.
 */

export const visits = pgTable("visits", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  inviteeId: text("invitee_id").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  /** Last heard from: an open, a beat or a question. */
  lastBeatAt: timestamp("last_beat_at", { withTimezone: true }).notNull(),
  /** The beat clamp's watermark: only beats move it, so an open or a question never shortens the next beat. */
  lastCountedAt: timestamp("last_counted_at", { withTimezone: true }).notNull(),
  leavingAt: timestamp("leaving_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  firstItem: text("first_item"),
  lastItem: text("last_item"),
  lastPart: text("last_part"),
  /** A coarse browser family ("Safari on iOS"), never the user agent and never an address. */
  browser: text("browser").notNull(),
  seconds: integer("seconds").notNull().default(0),
  /** When it passed the room's threshold and counted as an open. */
  openedAt: timestamp("opened_at", { withTimezone: true }),
  /** When its progress was last written to the inbox. */
  progressAt: timestamp("progress_at", { withTimezone: true }),
  /** Why nothing about it went outward, if nothing did. */
  quiet: text("quiet"),
});

export const visitItems = pgTable(
  "visit_items",
  {
    organisationId: text("organisation_id").notNull(),
    visitId: text("visit_id").notNull(),
    /** The room item's id, or `_home` for a room home with no home item. */
    itemKey: text("item_key").notNull(),
    itemId: text("item_id"),
    version: integer("version"),
    cut: text("cut").$type<"open" | "locked">(),
    /** The SHA-256 it was shown, for a reference (0041): its pinned hash. */
    sha256: text("sha256"),
    seconds: integer("seconds").notNull().default(0),
    maxDepth: real("max_depth").notNull().default(0),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.visitId, t.itemKey] })],
);

export const visitPages = pgTable(
  "visit_pages",
  {
    organisationId: text("organisation_id").notNull(),
    visitId: text("visit_id").notNull(),
    itemKey: text("item_key").notNull(),
    /** A PDF's page number, or an artifact's or a doc's section id. */
    part: text("part").notNull(),
    seconds: integer("seconds").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.visitId, t.itemKey, t.part] })],
);

export const roomQuestions = pgTable("room_questions", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  inviteeId: text("invitee_id").notNull(),
  visitId: text("visit_id"),
  itemKey: text("item_key").notNull(),
  itemId: text("item_id"),
  part: text("part"),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** Replied to here, or marked answered (0045); set with `answeredBy`. */
  answeredAt: timestamp("answered_at", { withTimezone: true }),
  answeredBy: text("answered_by"),
});

/** What the room's people wrote back to a question (0045): mailed to the person who asked, shown to them alone. */
export const roomReplies = pgTable("room_replies", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  questionId: text("question_id").notNull(),
  authorId: text("author_id").notNull(),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

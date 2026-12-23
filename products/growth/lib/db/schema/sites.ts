import { sql } from "drizzle-orm";
import { boolean, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import type { FormChangeAnswer } from "./pages";

// Mirrors its migrations: change both together.

/** `inline`: an inline piece drawn. */
export type SiteCountEvent = "shown" | "closed" | "inline" | "signup" | "survey_shown" | "survey_closed" | "survey_started";

export interface SiteWallRow {
  key: string;
  name: string;
  heading: string;
  testimonialIds: string[];
  layout: "grid" | "list";
}

export const sites = pgTable(
  "sites",
  {
    id: text("id").primaryKey(),
    publicKey: text("public_key").notNull().unique("sites_public_key_key"),
    name: text("name").notNull(),
    /** `https://host`, nothing after it, at most 5. */
    origins: text("origins").array().notNull(),
    privacyUrl: text("privacy_url").notNull().default(""),
    formIds: text("form_ids").array().notNull().default(sql`'{}'::text[]`),
    guideIds: text("guide_ids").array().notNull().default(sql`'{}'::text[]`),
    popup: jsonb("popup").$type<Record<string, unknown>>().notNull().default({}),
    popupOn: boolean("popup_on").notNull().default(false),
    walls: jsonb("walls").$type<SiteWallRow[]>().notNull().default([]),
    /** Never held. */
    needsPrivacyNotice: boolean("needs_privacy_notice").notNull().default(false),
    /** At most once an hour each. */
    lastSeen: jsonb("last_seen").$type<Record<string, string>>().notNull().default({}),
    switchedOffAt: timestamp("switched_off_at", { withTimezone: true }),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: text("archived_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("sites_list_idx").on(t.updatedAt.desc(), t.id.desc()), index("sites_waiting_idx").on(t.askedAt).where(sql`asked_at IS NOT NULL`)],
);

export const siteChanges = pgTable(
  "site_changes",
  {
    id: text("id").primaryKey(),
    siteId: text("site_id")
      .notNull()
      .references(() => sites.id, { onDelete: "cascade" }),
    change: jsonb("change").$type<Record<string, unknown>>().notNull(),
    fields: text("fields").array().notNull(),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }).notNull().defaultNow(),
    askNote: text("ask_note"),
    answer: text("answer").$type<FormChangeAnswer>(),
    answeredBy: text("answered_by").references(() => users.id, { onDelete: "set null" }),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    answerNote: text("answer_note"),
  },
  (t) => [uniqueIndex("site_changes_open_key").on(t.siteId).where(sql`answered_at IS NULL`), index("site_changes_waiting_idx").on(t.askedAt).where(sql`answered_at IS NULL`)],
);

/** Nothing about a visitor. The piece is a form or guide key, or ''. */
export const siteCounts = pgTable(
  "site_counts",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => sites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    event: text("event").notNull().$type<SiteCountEvent>(),
    piece: text("piece").notNull().default(""),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day, t.event, t.piece] })],
);

import { sql } from "drizzle-orm";
import { boolean, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique } from "drizzle-orm/pg-core";
import { users } from "./auth";

/** Mirrors the reports migrations: change both together. A report is a definition, never data. */

export type ReportChart = "none" | "bars" | "time" | "stack";

export const reports = pgTable(
  "reports",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    dataset: text("dataset").notNull(),
    columns: jsonb("columns").$type<string[]>().notNull(),
    filters: jsonb("filters").$type<unknown[]>().notNull().default([]),
    groupBy: jsonb("group_by").$type<string[]>().notNull().default([]),
    measures: jsonb("measures").$type<string[]>().notNull().default(["count"]),
    sort: jsonb("sort").$type<{ by: string; dir: "asc" | "desc" } | null>(),
    rowLimit: integer("row_limit").notNull().default(50),
    period: text("period").notNull().default("30d"),
    compare: text("compare").notNull().default("none").$type<"none" | "previous" | "year">(),
    chart: text("chart").notNull().default("none").$type<ReportChart>(),
    viewersMayFilter: boolean("viewers_may_filter").notNull().default(true),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "cascade" }),
    state: text("state").notNull().default("live").$type<"live" | "archived">(),
    fingerprint: text("fingerprint").notNull(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    // When a filter naming an erased person was taken off.
    filtersDroppedAt: timestamp("filters_dropped_at", { withTimezone: true }),
  },
  (t) => [
    index("reports_live_idx").on(t.ownerId, sql`lower(${t.name})`).where(sql`state = 'live'`),
    index("reports_archived_idx").on(t.archivedAt).where(sql`state = 'archived'`),
  ],
);

export interface BoardCard {
  id: string;
  kind: "report" | "figure" | "text";
  report_id?: string;
  measure?: string;
  words?: string;
  width: 1 | 2 | 3;
  /** Null: the board's. */
  period?: string | null;
  title?: string | null;
}

export const boards = pgTable(
  "boards",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    cards: jsonb("cards").$type<BoardCard[]>().notNull().default([]),
    period: text("period").notNull().default("30d"),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "cascade" }),
    state: text("state").notNull().default("live").$type<"live" | "archived">(),
    fingerprint: text("fingerprint").notNull(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    index("boards_live_idx").on(t.ownerId, sql`lower(${t.name})`).where(sql`state = 'live'`),
    index("boards_archived_idx").on(t.archivedAt).where(sql`state = 'archived'`),
  ],
);

/**
 * The token is a digest and sealed. `mail_id` references `results_reports` (cascade) in the migration; the mirror
 * leaves it out so the two schema files do not import each other.
 */
export const reportLinks = pgTable(
  "report_links",
  {
    id: text("id").primaryKey(),
    tokenDigest: text("token_digest").notNull().unique("report_links_token_digest_key"),
    tokenSealed: text("token_sealed").notNull(),
    reportId: text("report_id")
      .notNull()
      .references(() => reports.id, { onDelete: "cascade" }),
    mailId: text("mail_id").notNull(),
    periodKey: text("period_key").notNull(),
    fromDay: date("from_day").notNull(),
    toDay: date("to_day").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    firstOpenedAt: timestamp("first_opened_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("report_links_once").on(t.mailId, t.reportId, t.periodKey), index("report_links_expires_idx").on(t.expiresAt), index("report_links_report_idx").on(t.reportId)],
);

export const reportLinkDays = pgTable(
  "report_link_days",
  {
    linkId: text("link_id")
      .notNull()
      .references(() => reportLinks.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    downloads: integer("downloads").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.linkId, t.day] })],
);

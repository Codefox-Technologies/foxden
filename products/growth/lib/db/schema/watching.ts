import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { destinations } from "./destinations";

// Mirrors its migrations: change both together.

/** Never faster than six hours. */
export type WatchEvery = "6h" | "12h" | "1d" | "1w";
/** `refused` by the site (its robots.txt, or a 401 or 403); failing: three reads in a row, or a 410. */
export type PageWatchState = "watching" | "paused" | "refused" | "failing" | "archived";
export interface WatchTell {
  managers: boolean;
  people: string[];
}
/** `baseline`: the first read, never an alert. */
export type PageVersionStatus = "baseline" | "changed";

export const pageWatches = pgTable(
  "page_watches",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    url: text("url").notNull(),
    host: text("host").notNull(),
    selector: text("selector"),
    every: text("every").notNull().default("1d").$type<WatchEvery>(),
    ignoreTexts: text("ignore_texts").array().notNull().default(sql`'{}'::text[]`),
    tell: jsonb("tell").$type<WatchTell>().notNull().default({ managers: true, people: [] }),
    state: text("state").notNull().default("watching").$type<PageWatchState>(),
    stateNote: text("state_note"),
    robotsAt: timestamp("robots_at", { withTimezone: true }),
    robotsAllowed: boolean("robots_allowed"),
    /** Seconds, as its site's robots.txt sets; null: none. */
    crawlDelayS: integer("crawl_delay_s"),
    etag: text("etag"),
    lastModified: text("last_modified"),
    rebase: boolean("rebase").notNull().default(false),
    /** A page that changes at every read is told on the watch. */
    changesInARow: smallint("changes_in_a_row").notNull().default(0),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    lastChangedAt: timestamp("last_changed_at", { withTimezone: true }),
    lastFiredAt: timestamp("last_fired_at", { withTimezone: true }),
    lastVersion: integer("last_version").notNull().default(0),
    failures: smallint("failures").notNull().default(0),
    nextCheckAt: timestamp("next_check_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    index("page_watches_due_idx").on(t.nextCheckAt).where(sql`state = 'watching'`),
    index("page_watches_host_idx").on(t.host, t.lastCheckedAt),
    index("page_watches_list_idx").on(t.createdAt.desc(), t.id).where(sql`state <> 'archived'`),
  ],
);

export const pageWatchVersions = pgTable(
  "page_watch_versions",
  {
    watchId: text("watch_id")
      .notNull()
      .references(() => pageWatches.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().$type<PageVersionStatus>(),
    /** Null past the caps (20,000 words, 200 KB): the hash alone is kept. */
    text: text("text"),
    sha256: text("sha256").notNull(),
    words: integer("words").notNull(),
    wordsChanged: integer("words_changed"),
  },
  (t) => [primaryKey({ columns: [t.watchId, t.version] }), index("page_watch_versions_fetched_idx").on(t.fetchedAt)],
);

export const pageWatchDestinations = pgTable(
  "page_watch_destinations",
  {
    watchId: text("watch_id")
      .notNull()
      .references(() => pageWatches.id, { onDelete: "cascade" }),
    destinationId: text("destination_id")
      .notNull()
      .references(() => destinations.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.watchId, t.destinationId] }), index("page_watch_destinations_destination_idx").on(t.destinationId)],
);

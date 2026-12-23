import { sql } from "drizzle-orm";
import { bigint, boolean, customType, date, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp } from "drizzle-orm/pg-core";
import { contacts } from "./audience";
import { users } from "./auth";
import { forms } from "./forms";
import { pages } from "./pages";
import { boards } from "./reports";
import { siteVisitors, siteVisits, trackedSites } from "./revenue";
import { destinations } from "./destinations";
import { senders } from "./sending";

/**
 * Mirrors the analytics migrations (`lib/areas/migrations.ts`): change both together. Its columns on revenue's tables
 * stay in revenue's file.
 */

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** The whole shape it would have, and whether its password goes. */
export interface ShareChange {
  name: string;
  siteId: string | null;
  viewId: string | null;
  sections: string[];
  funnelIds: string[];
  periods: string[];
  foldSmall: boolean;
  embed: boolean;
  endsAt: string | null;
  removePassword: boolean;
  // Absent on older rows.
  reportIds?: string[];
  boardId?: string | null;
  parts?: Record<string, RiderPart>;
}

/** Its fingerprint as released, and whether its release is a manager's. */
export interface RiderPart {
  fp: string;
  manager: boolean;
}

export const analyticsSettings = pgTable("analytics_settings", {
  id: text("id").primaryKey().default("default"),
  pagesViewsOnly: boolean("pages_views_only").notNull().default(false),
  blogViewsOnly: boolean("blog_views_only").notNull().default(false),
  pagesNoCountries: boolean("pages_no_countries").notNull().default(false),
  blogNoCountries: boolean("blog_no_countries").notNull().default(false),
  geoFileMonth: text("geo_file_month"),
  geoCheckedAt: timestamp("geo_checked_at", { withTimezone: true }),
  geoTrouble: text("geo_trouble"),
  /** Fetched only while a site reads regions. */
  geoCityMonth: text("geo_city_month"),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  asked: jsonb("asked").$type<Record<string, boolean>>(),
  askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
  askedAt: timestamp("asked_at", { withTimezone: true }),
  askNote: text("ask_note"),
  sentBackNote: text("sent_back_note"),
});

export const pageVisitDays = pgTable(
  "page_visit_days",
  {
    pageId: text("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    visitors: integer("visitors").notNull().default(0),
    visits: integer("visits").notNull().default(0),
    bounces: integer("bounces").notNull().default(0),
    visitSeconds: bigint("visit_seconds", { mode: "number" }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.day] })],
);

export const blogVisitDays = pgTable(
  "blog_visit_days",
  {
    target: text("target").notNull(),
    day: date("day").notNull(),
    visitors: integer("visitors").notNull().default(0),
    visits: integer("visits").notNull().default(0),
    bounces: integer("bounces").notNull().default(0),
    visitSeconds: bigint("visit_seconds", { mode: "number" }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.target, t.day] })],
);

export const siteCountryDays = pgTable(
  "site_country_days",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    country: text("country").notNull(),
    region: text("region").notNull().default(""),
    views: integer("views").notNull().default(0),
    visitors: integer("visitors").notNull().default(0),
    visits: integer("visits").notNull().default(0),
    bounces: integer("bounces").notNull().default(0),
    visitSeconds: bigint("visit_seconds", { mode: "number" }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day, t.country, t.region] })],
);

export const pageCountryDays = pgTable(
  "page_country_days",
  {
    pageId: text("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    country: text("country").notNull(),
    region: text("region").notNull().default(""),
    views: integer("views").notNull().default(0),
    visitors: integer("visitors").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.day, t.country, t.region] })],
);

export const blogCountryDays = pgTable(
  "blog_country_days",
  {
    target: text("target").notNull(),
    day: date("day").notNull(),
    country: text("country").notNull(),
    region: text("region").notNull().default(""),
    views: integer("views").notNull().default(0),
    visitors: integer("visitors").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.target, t.day, t.country, t.region] })],
);

export const siteLandingDays = pgTable(
  "site_landing_days",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    path: text("path").notNull(),
    source: text("source").notNull().default(""),
    medium: text("medium").notNull().default(""),
    campaign: text("campaign").notNull().default(""),
    referrerHost: text("referrer_host").notNull().default(""),
    arrivals: integer("arrivals").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day, t.path, t.source, t.medium, t.campaign, t.referrerHost] })],
);

export const siteDeviceDays = pgTable(
  "site_device_days",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    device: text("device").notNull(),
    browser: text("browser").notNull(),
    os: text("os").notNull(),
    views: integer("views").notNull().default(0),
    arrivals: integer("arrivals").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day, t.device, t.browser, t.os] })],
);

export const siteEventDays = pgTable(
  "site_event_days",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    currency: text("currency").notNull().default(""),
    events: integer("events").notNull().default(0),
    valueMinor: bigint("value_minor", { mode: "number" }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day, t.name, t.currency] })],
);

export const siteEventPageDays = pgTable(
  "site_event_page_days",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    name: text("name").notNull(),
    path: text("path").notNull(),
    events: integer("events").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day, t.name, t.path] })],
);

export const siteEventSourceDays = pgTable(
  "site_event_source_days",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    name: text("name").notNull(),
    source: text("source").notNull().default(""),
    medium: text("medium").notNull().default(""),
    campaign: text("campaign").notNull().default(""),
    referrerHost: text("referrer_host").notNull().default(""),
    events: integer("events").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day, t.name, t.source, t.medium, t.campaign, t.referrerHost] })],
);

export const siteEventPropDays = pgTable(
  "site_event_prop_days",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    name: text("name").notNull(),
    key: text("key").notNull(),
    value: text("value").notNull(),
    currency: text("currency").notNull().default(""),
    events: integer("events").notNull().default(0),
    valueMinor: bigint("value_minor", { mode: "number" }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day, t.name, t.key, t.value, t.currency] })],
);

export const siteEngagementDays = pgTable(
  "site_engagement_days",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    path: text("path").notNull(),
    reports: integer("reports").notNull().default(0),
    engagedMs: bigint("engaged_ms", { mode: "number" }).notNull().default(0),
    scroll25: integer("scroll_25").notNull().default(0),
    scroll50: integer("scroll_50").notNull().default(0),
    scroll75: integer("scroll_75").notNull().default(0),
    scroll100: integer("scroll_100").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day, t.path] })],
);

export const siteFlowDays = pgTable(
  "site_flow_days",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    fromPath: text("from_path").notNull(),
    toPath: text("to_path").notNull(),
    n: integer("n").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day, t.fromPath, t.toPath] })],
);

/** No owner: everyone's. */
export const trackedEvents = pgTable(
  "tracked_events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    visitorId: text("visitor_id")
      .notNull()
      .references(() => siteVisitors.id, { onDelete: "cascade" }),
    visitId: bigint("visit_id", { mode: "number" }).references(() => siteVisits.id, { onDelete: "cascade" }),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true }).notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    path: text("path").notNull(),
    props: jsonb("props").$type<Record<string, string>>().notNull().default({}),
    valueMinor: bigint("value_minor", { mode: "number" }),
    currency: text("currency").notNull().default(""),
    source: text("source").notNull().default("site").$type<"site">(),
    origin: text("origin").notNull().unique("tracked_events_origin_key"),
  },
  (t) => [
    index("tracked_events_visit_idx").on(t.visitId),
    index("tracked_events_visitor_idx").on(t.visitorId, t.at),
    index("tracked_events_contact_idx").on(t.contactId, t.at).where(sql`contact_id IS NOT NULL`),
    index("tracked_events_site_idx").on(t.siteId, t.at),
    index("tracked_events_at_idx").on(t.at),
  ],
);

export const savedViews = pgTable(
  "saved_views",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "cascade" }),
    siteId: text("site_id").references(() => trackedSites.id, { onDelete: "cascade" }),
    scope: text("scope").notNull().$type<"all" | "site" | "growth">(),
    filters: jsonb("filters").$type<unknown[]>().notNull().default([]),
    period: text("period").notNull(),
    compare: text("compare").notNull().default("none").$type<"none" | "previous" | "year">(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("saved_views_owner_idx").on(t.ownerId, t.name)],
);

export const resultsNotes = pgTable(
  "results_notes",
  {
    id: text("id").primaryKey(),
    day: date("day").notNull(),
    siteId: text("site_id").references(() => trackedSites.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: text("removed_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("results_notes_day_idx").on(t.day).where(sql`removed_at IS NULL`)],
);

/** `*` only at the path's end. Each kind's columns are paired in the table both ways. */
export const goals = pgTable(
  "goals",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    siteId: text("site_id").references(() => trackedSites.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().$type<"event" | "page" | "signup">(),
    eventName: text("event_name"),
    propKey: text("prop_key"),
    propValue: text("prop_value"),
    pathPattern: text("path_pattern"),
    formId: text("form_id").references(() => forms.id, { onDelete: "cascade" }),
    valueKind: text("value_kind").notNull().default("none").$type<"none" | "fixed" | "event">(),
    valueMinor: bigint("value_minor", { mode: "number" }),
    currency: text("currency"),
    position: integer("position").notNull().default(0),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [index("goals_live_idx").on(t.position, t.createdAt).where(sql`archived_at IS NULL`)],
);

/** Deleted at the day's turn. */
export const analyticsDayVisits = pgTable(
  "analytics_day_visits",
  {
    surface: text("surface").notNull(),
    day: date("day").notNull(),
    dayNumber: integer("day_number").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull(),
    pages: integer("pages").notNull(),
    entry: text("entry").notNull(),
    seen: text("seen").array().notNull(),
  },
  (t) => [primaryKey({ columns: [t.surface, t.day, t.dayNumber] })],
);

/** Deleted at the next day's first count. */
export const analyticsDaySalts = pgTable("analytics_day_salts", {
  day: date("day").primaryKey(),
  salt: bytea("salt").notNull(),
  madeAt: timestamp("made_at", { withTimezone: true }).notNull().defaultNow(),
});

export const siteVisitorDays = pgTable(
  "site_visitor_days",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    visitors: integer("visitors").notNull().default(0),
    visits: integer("visits").notNull().default(0),
    bounces: integer("bounces").notNull().default(0),
    visitSeconds: bigint("visit_seconds", { mode: "number" }).notNull().default(0),
    pages: integer("pages").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day] })],
);

/** It holds no code and no address. */
export const siteVisitRows = pgTable(
  "site_visit_rows",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    dayNumber: integer("day_number").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull(),
    host: text("host").notNull(),
    entry: text("entry").notNull(),
    exit: text("exit").notNull(),
    paths: text("paths").array().notNull(),
    pathSecs: integer("path_secs").array().notNull(),
    actions: text("actions").array().notNull().default(sql`'{}'::text[]`),
    actionSecs: integer("action_secs").array().notNull().default(sql`'{}'::integer[]`),
    pages: integer("pages").notNull(),
    seconds: integer("seconds").notNull().default(0),
    bounced: boolean("bounced").notNull(),
    source: text("source").notNull().default(""),
    medium: text("medium").notNull().default(""),
    campaign: text("campaign").notNull().default(""),
    content: text("content").notNull().default(""),
    term: text("term").notNull().default(""),
    referrerHost: text("referrer_host").notNull().default(""),
    clickKind: text("click_kind").notNull().default(""),
    country: text("country").notNull().default(""),
    region: text("region").notNull().default(""),
    device: text("device").notNull().default(""),
    browser: text("browser").notNull().default(""),
    os: text("os").notNull().default(""),
    visitId: bigint("visit_id", { mode: "number" }).references(() => siteVisits.id, { onDelete: "set null" }),
    /** Read by the digest into paths' windows, once. */
    digested: boolean("digested").notNull().default(false),
  },
  (t) => [
    index("site_visit_rows_undigested_idx").on(t.lastAt).where(sql`NOT digested`),
    index("site_visit_rows_day_idx").on(t.siteId, t.day, t.dayNumber),
    index("site_visit_rows_started_idx").on(t.siteId, t.startedAt),
    index("site_visit_rows_visit_idx").on(t.visitId).where(sql`visit_id IS NOT NULL`),
    index("site_visit_rows_paths_idx").using("gin", t.paths),
    // The same cell as `lib/analytics/query.ts`' CELL.
    index("site_visit_rows_cell_idx").on(
      t.siteId,
      sql`(hashtextextended(source || E'\\x1f' || medium || E'\\x1f' || campaign || E'\\x1f' || content || E'\\x1f' || term || E'\\x1f' || referrer_host || E'\\x1f' || click_kind || E'\\x1f' || country || E'\\x1f' || region || E'\\x1f' || device || E'\\x1f' || browser || E'\\x1f' || os, 0))`,
      t.day,
    ),
  ],
);

/**
 * Each closed visit row is added once, with the day numbers of its visitors, so the visitors under a filter are
 * counted apart.
 */
export const siteVisitCells = pgTable(
  "site_visit_cells",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    cell: bigint("cell", { mode: "bigint" }).notNull(),
    source: text("source").notNull(),
    medium: text("medium").notNull(),
    campaign: text("campaign").notNull(),
    content: text("content").notNull(),
    term: text("term").notNull(),
    referrerHost: text("referrer_host").notNull(),
    clickKind: text("click_kind").notNull(),
    country: text("country").notNull(),
    region: text("region").notNull(),
    device: text("device").notNull(),
    browser: text("browser").notNull(),
    os: text("os").notNull(),
    visits: integer("visits").notNull(),
    bounces: integer("bounces").notNull(),
    seconds: bigint("seconds", { mode: "number" }).notNull(),
    pages: bigint("pages", { mode: "number" }).notNull(),
    numbers: integer("numbers").array().notNull(),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day, t.cell] })],
);

/** At most 2,000 kinds a site a day, the rest under `{other}`. */
export const pathDays = pgTable(
  "path_days",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    steps: text("steps").array().notNull(),
    atStart: boolean("at_start").notNull(),
    atEnd: boolean("at_end").notNull(),
    visits: integer("visits").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day, t.steps, t.atStart, t.atEnd] }), index("path_days_first_idx").on(t.siteId, sql`(steps[1])`, t.day)],
);

export const pathMonths = pgTable(
  "path_months",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    month: date("month").notNull(),
    steps: text("steps").array().notNull(),
    atStart: boolean("at_start").notNull(),
    atEnd: boolean("at_end").notNull(),
    visits: integer("visits").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.month, t.steps, t.atStart, t.atEnd] })],
);

export const funnels = pgTable(
  "funnels",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    kind: text("kind").notNull().$type<"visit" | "people">(),
    siteId: text("site_id").references(() => trackedSites.id, { onDelete: "cascade" }),
    steps: jsonb("steps").$type<Array<{ kind: string; value: string | null }>>().notNull(),
    windowMinutes: integer("window_minutes"),
    orderMode: text("order_mode").notNull().default("in_order").$type<"in_order" | "strict" | "first_last">(),
    fingerprint: text("fingerprint").notNull(),
    builtFingerprint: text("built_fingerprint"),
    builtSteps: jsonb("built_steps").$type<Array<{ kind: string; value: string | null }>>(),
    builtAt: timestamp("built_at", { withTimezone: true }),
    buildProgress: smallint("build_progress"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [index("funnels_live_idx").on(t.createdAt).where(sql`archived_at IS NULL`)],
);

export const funnelEntries = pgTable(
  "funnel_entries",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    funnelId: text("funnel_id")
      .notNull()
      .references(() => funnels.id, { onDelete: "cascade" }),
    fingerprint: text("fingerprint").notNull(),
    entrantKind: text("entrant_kind").notNull().$type<"visit" | "browser" | "person">(),
    visitRowId: bigint("visit_row_id", { mode: "number" }).references(() => siteVisitRows.id, { onDelete: "cascade" }),
    visitorId: text("visitor_id").references(() => siteVisitors.id, { onDelete: "cascade" }),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    enteredAt: timestamp("entered_at", { withTimezone: true }).notNull(),
    reached: smallint("reached").notNull(),
    stepAt: timestamp("step_at", { withTimezone: true }).array().notNull(),
    source: text("source").notNull().default(""),
    medium: text("medium").notNull().default(""),
    campaign: text("campaign").notNull().default(""),
    referrerHost: text("referrer_host").notNull().default(""),
    clickKind: text("click_kind").notNull().default(""),
    device: text("device").notNull().default(""),
    country: text("country").notNull().default(""),
    /** Its row's site, day and day number, hashed. */
    visitorDay: bigint("visitor_day", { mode: "bigint" }),
  },
  (t) => [
    // The migration made it INCLUDE (reached, step_at, visitor_day, visitor_id, contact_id), so a page's medians and
    // visitors read from the index alone; drizzle cannot say INCLUDE, so the migration is the index's record.
    index("funnel_entries_period_idx").on(t.funnelId, t.fingerprint, t.enteredAt),
    index("funnel_entries_visitor_idx").on(t.visitorId).where(sql`visitor_id IS NOT NULL`),
    index("funnel_entries_contact_idx").on(t.contactId).where(sql`contact_id IS NOT NULL`),
  ],
);

export const funnelDays = pgTable(
  "funnel_days",
  {
    funnelId: text("funnel_id")
      .notNull()
      .references(() => funnels.id, { onDelete: "cascade" }),
    fingerprint: text("fingerprint").notNull(),
    day: date("day").notNull(),
    part: bigint("part", { mode: "bigint" }).notNull(),
    source: text("source").notNull(),
    medium: text("medium").notNull(),
    campaign: text("campaign").notNull(),
    referrerHost: text("referrer_host").notNull(),
    clickKind: text("click_kind").notNull(),
    device: text("device").notNull(),
    country: text("country").notNull(),
    entered: integer("entered").notNull(),
    reached: integer("reached").array().notNull(),
  },
  (t) => [primaryKey({ columns: [t.funnelId, t.fingerprint, t.day, t.part] })],
);

export const siteVisitDays = pgTable(
  "site_visit_days",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    visits: integer("visits").notNull(),
    numbers: integer("numbers").array().notNull(),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day] })],
);

/** `after` 0 is the cohort itself. */
export const retentionCohorts = pgTable("retention_cohorts", {
  siteId: text("site_id").references(() => trackedSites.id, { onDelete: "cascade" }),
  who: text("who").notNull().$type<"browsers" | "people">(),
  backBy: text("back_by").notNull(),
  grain: text("grain").notNull().$type<"week" | "month">(),
  cohortStart: date("cohort_start").notNull(),
  after: smallint("after").notNull(),
  size: integer("size").notNull(),
  back: integer("back").notNull(),
  builtAt: timestamp("built_at", { withTimezone: true }).notNull().defaultNow(),
});

export const resultsShares = pgTable(
  "results_shares",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    tokenDigest: text("token_digest").notNull().unique("results_shares_token_digest_key"),
    tokenSealed: text("token_sealed").notNull(),
    siteId: text("site_id").references(() => trackedSites.id, { onDelete: "cascade" }),
    viewId: text("view_id").references(() => savedViews.id, { onDelete: "restrict" }),
    sections: text("sections").array().notNull(),
    funnelIds: text("funnel_ids").array().notNull().default(sql`'{}'::text[]`),
    periods: text("periods").array().notNull(),
    foldSmall: boolean("fold_small").notNull().default(false),
    passwordHash: text("password_hash"),
    passwordSetAt: timestamp("password_set_at", { withTimezone: true }),
    passwordMisses: integer("password_misses").notNull().default(0),
    passwordMissesOn: text("password_misses_on"),
    embed: boolean("embed").notNull().default(false),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    state: text("state").notNull().$type<"waiting" | "live" | "ended" | "revoked">(),
    fingerprint: text("fingerprint").notNull(),
    releasedFingerprint: text("released_fingerprint"),
    releasedBy: text("released_by").references(() => users.id, { onDelete: "set null" }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    askedChange: jsonb("asked_change").$type<ShareChange>(),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    sentBackNote: text("sent_back_note"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    revokedBy: text("revoked_by").references(() => users.id, { onDelete: "set null" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastViewedOn: date("last_viewed_on"),
    reportIds: text("report_ids").array().notNull().default(sql`'{}'::text[]`),
    boardId: text("board_id").references(() => boards.id, { onDelete: "set null" }),
    parts: jsonb("parts").$type<Record<string, RiderPart>>().notNull().default({}),
  },
  (t) => [
    index("results_shares_live_idx").on(t.endsAt).where(sql`state = 'live'`),
    index("results_shares_report_ids_idx").using("gin", t.reportIds).where(sql`state IN ('waiting', 'live')`),
    index("results_shares_board_idx").on(t.boardId).where(sql`board_id IS NOT NULL`),
  ],
);

export const resultsShareDays = pgTable(
  "results_share_days",
  {
    shareId: text("share_id")
      .notNull()
      .references(() => resultsShares.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    views: integer("views").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.shareId, t.day] })],
);

export const analyticsMonthFolds = pgTable("analytics_month_folds", {
  month: date("month").primaryKey(),
  foldedAt: timestamp("folded_at", { withTimezone: true }).notNull().defaultNow(),
});

// The month twins of the day counts: the same keys with `month` for `day`.
const siteRef = () => text("site_id").notNull().references(() => trackedSites.id, { onDelete: "cascade" });
const n = (name: string) => integer(name).notNull().default(0);
const big = (name: string) => bigint(name, { mode: "number" }).notNull().default(0);
const blank = (name: string) => text(name).notNull().default("");

export const sitePageMonths = pgTable(
  "site_page_months",
  { siteId: siteRef(), month: date("month").notNull(), host: blank("host"), path: text("path").notNull(), views: n("views"), arrivals: n("arrivals"), visitors: n("visitors"), entries: n("entries"), entryBounces: n("entry_bounces"), entrySeconds: big("entry_seconds"), exits: n("exits") },
  (t) => [primaryKey({ columns: [t.siteId, t.month, t.host, t.path] })],
);
export const siteSourceMonths = pgTable(
  "site_source_months",
  {
    siteId: siteRef(),
    month: date("month").notNull(),
    source: blank("source"),
    medium: blank("medium"),
    campaign: blank("campaign"),
    content: blank("content"),
    term: blank("term"),
    referrerHost: blank("referrer_host"),
    clickKind: blank("click_kind"),
    views: n("views"),
    arrivals: n("arrivals"),
    visitors: n("visitors"),
    visits: n("visits"),
    bounces: n("bounces"),
    visitSeconds: big("visit_seconds"),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.month, t.source, t.medium, t.campaign, t.content, t.term, t.referrerHost, t.clickKind] })],
);
export const siteLandingMonths = pgTable(
  "site_landing_months",
  { siteId: siteRef(), month: date("month").notNull(), path: text("path").notNull(), source: blank("source"), medium: blank("medium"), campaign: blank("campaign"), referrerHost: blank("referrer_host"), arrivals: n("arrivals") },
  (t) => [primaryKey({ columns: [t.siteId, t.month, t.path, t.source, t.medium, t.campaign, t.referrerHost] })],
);
export const siteDeviceMonths = pgTable(
  "site_device_months",
  { siteId: siteRef(), month: date("month").notNull(), device: text("device").notNull(), browser: text("browser").notNull(), os: text("os").notNull(), views: n("views"), arrivals: n("arrivals") },
  (t) => [primaryKey({ columns: [t.siteId, t.month, t.device, t.browser, t.os] })],
);
export const siteEventMonths = pgTable(
  "site_event_months",
  { siteId: siteRef(), month: date("month").notNull(), name: text("name").notNull(), kind: text("kind").notNull(), currency: blank("currency"), events: n("events"), valueMinor: big("value_minor") },
  (t) => [primaryKey({ columns: [t.siteId, t.month, t.name, t.currency] })],
);
export const siteEventPageMonths = pgTable(
  "site_event_page_months",
  { siteId: siteRef(), month: date("month").notNull(), name: text("name").notNull(), path: text("path").notNull(), events: n("events") },
  (t) => [primaryKey({ columns: [t.siteId, t.month, t.name, t.path] })],
);
export const siteEventSourceMonths = pgTable(
  "site_event_source_months",
  { siteId: siteRef(), month: date("month").notNull(), name: text("name").notNull(), source: blank("source"), medium: blank("medium"), campaign: blank("campaign"), referrerHost: blank("referrer_host"), events: n("events") },
  (t) => [primaryKey({ columns: [t.siteId, t.month, t.name, t.source, t.medium, t.campaign, t.referrerHost] })],
);
export const siteEventPropMonths = pgTable(
  "site_event_prop_months",
  { siteId: siteRef(), month: date("month").notNull(), name: text("name").notNull(), key: text("key").notNull(), value: text("value").notNull(), currency: blank("currency"), events: n("events"), valueMinor: big("value_minor") },
  (t) => [primaryKey({ columns: [t.siteId, t.month, t.name, t.key, t.value, t.currency] })],
);
export const siteEngagementMonths = pgTable(
  "site_engagement_months",
  { siteId: siteRef(), month: date("month").notNull(), path: text("path").notNull(), reports: n("reports"), engagedMs: big("engaged_ms"), scroll25: n("scroll_25"), scroll50: n("scroll_50"), scroll75: n("scroll_75"), scroll100: n("scroll_100") },
  (t) => [primaryKey({ columns: [t.siteId, t.month, t.path] })],
);
export const siteFlowMonths = pgTable(
  "site_flow_months",
  { siteId: siteRef(), month: date("month").notNull(), fromPath: text("from_path").notNull(), toPath: text("to_path").notNull(), n: n("n") },
  (t) => [primaryKey({ columns: [t.siteId, t.month, t.fromPath, t.toPath] })],
);

/** The whole shape it would have. */
export interface ReportChange {
  name: string;
  siteId: string | null;
  viewId: string | null;
  sections: string[];
  funnelIds: string[];
  foldSmall: boolean;
  frequency: "weekly" | "monthly";
  weekday: number;
  hour: number;
  senderId: string | null;
  shareId: string | null;
  // Absent on older rows.
  reportIds?: string[];
  parts?: Record<string, RiderPart>;
}

export const resultsReports = pgTable(
  "results_reports",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    siteId: text("site_id").references(() => trackedSites.id, { onDelete: "cascade" }),
    viewId: text("view_id").references(() => savedViews.id, { onDelete: "restrict" }),
    sections: text("sections").array().notNull(),
    funnelIds: text("funnel_ids").array().notNull().default(sql`'{}'::text[]`),
    foldSmall: boolean("fold_small").notNull().default(false),
    frequency: text("frequency").notNull().$type<"weekly" | "monthly">(),
    weekday: smallint("weekday").notNull().default(1),
    hour: smallint("hour").notNull().default(8),
    timeZone: text("time_zone").notNull().default("UTC"),
    senderId: text("sender_id").references(() => senders.id, { onDelete: "set null" }),
    shareId: text("share_id").references(() => resultsShares.id, { onDelete: "set null" }),
    state: text("state").notNull().$type<"waiting" | "on" | "paused" | "archived">(),
    fingerprint: text("fingerprint").notNull(),
    releasedFingerprint: text("released_fingerprint"),
    releasedBy: text("released_by").references(() => users.id, { onDelete: "set null" }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    askedChange: jsonb("asked_change").$type<ReportChange>(),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    sentBackNote: text("sent_back_note"),
    nextAt: timestamp("next_at", { withTimezone: true }),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    reportIds: text("report_ids").array().notNull().default(sql`'{}'::text[]`),
    parts: jsonb("parts").$type<Record<string, RiderPart>>().notNull().default({}),
  },
  (t) => [
    index("results_reports_due_idx").on(t.nextAt).where(sql`state = 'on'`),
    index("results_reports_report_ids_idx").using("gin", t.reportIds).where(sql`state <> 'archived'`),
  ],
);

/** Each its own stop link. */
export const resultsReportRecipients = pgTable("results_report_recipients", {
  id: text("id").primaryKey(),
  reportId: text("report_id")
    .notNull()
    .references(() => resultsReports.id, { onDelete: "cascade" }),
  kind: text("kind").notNull().$type<"member" | "address" | "destination">(),
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  address: text("address"),
  addressDigest: text("address_digest"),
  destinationId: text("destination_id").references(() => destinations.id, { onDelete: "cascade" }),
  stopDigest: text("stop_digest").unique("results_report_recipients_stop_digest_key"),
  stopSealed: text("stop_sealed"),
  pending: boolean("pending").notNull().default(false),
  addedBy: text("added_by").references(() => users.id, { onDelete: "set null" }),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  removedAt: timestamp("removed_at", { withTimezone: true }),
  removedHow: text("removed_how").$type<"unsubscribe" | "person" | "manager" | "left">(),
});

/** At most one, whatever retries or workers do. */
export const resultsReportSends = pgTable(
  "results_report_sends",
  {
    reportId: text("report_id")
      .notNull()
      .references(() => resultsReports.id, { onDelete: "cascade" }),
    periodKey: text("period_key").notNull(),
    state: text("state").notNull().$type<"sending" | "sent" | "not_sent">(),
    reason: text("reason"),
    recipients: integer("recipients").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    posts: integer("posts").notNull().default(0),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.reportId, t.periodKey] })],
);

export const analyticsCursors = pgTable("analytics_cursors", {
  name: text("name").primaryKey().$type<"visits" | "touches" | "deals">(),
  lastId: bigint("last_id", { mode: "number" }).notNull().default(0),
  lastAt: timestamp("last_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

import { sql } from "drizzle-orm";
import { bigint, boolean, date, index, integer, jsonb, numeric, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { contacts } from "./audience";
import { users } from "./auth";

// Mirrors the revenue migrations: change both together.

export type TrackingMode = "off" | "count" | "remember";
export type AskRule = "ask" | "tell";
/** A time zone that places nobody. */
export type UnknownRule = "ask" | "elsewhere";
export type RegionId = "eu" | "uk" | "elsewhere" | "unknown";
export type CollectAuto = "outbound" | "download" | "form" | "not_found";
export type CreditModel = "first" | "last" | "linear";
export type ChannelField = "source" | "medium" | "campaign" | "referrer" | "click";
export type ChannelOp = "is" | "contains" | "starts" | "ends" | "any";
export interface ChannelCondition {
  field: ChannelField;
  op: ChannelOp;
  values: string[];
}

export const trackedSites = pgTable(
  "tracked_sites",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    hosts: text("hosts").array().notNull(),
    cookieDomain: text("cookie_domain"),
    mode: text("mode").notNull().default("off").$type<TrackingMode>(),
    askedMode: text("asked_mode").$type<Exclude<TrackingMode, "off">>(),
    askedHosts: text("asked_hosts").array().notNull().default(sql`'{}'::text[]`),
    /** Key to value. */
    askedFlags: jsonb("asked_flags").$type<Record<string, boolean>>().notNull().default({}),
    /** Read an ad click id's kind only after a visitor's yes. */
    clicksAfterYes: boolean("clicks_after_yes").notNull().default(false),
    /** Remember visitors only once the privacy notice's address is set. */
    needsPrivacyNotice: boolean("needs_privacy_notice").notNull().default(false),
    /** In every region. */
    rememberAfterYes: boolean("remember_after_yes").notNull().default(false),
    /** No visitor estimate. */
    viewsOnly: boolean("views_only").notNull().default(false),
    /** Only for visitors who said yes. */
    devicesAfterYes: boolean("devices_after_yes").notNull().default(false),
    noCountries: boolean("no_countries").notNull().default(false),
    /** DB-IP's City Lite file. */
    regions: boolean("regions").notNull().default(false),
    collectEvents: boolean("collect_events").notNull().default(true),
    collectAuto: text("collect_auto").array().notNull().default(sql`'{outbound,download,form,not_found}'::text[]`).$type<CollectAuto[]>(),
    collectEngagement: boolean("collect_engagement").notNull().default(true),
    fileEndings: text("file_endings").array().notNull().default(sql`'{pdf,docx,xlsx,pptx,zip,csv,dwg,step}'::text[]`),
    /** A tool's raise, waiting for a person: key to value. */
    askedCollect: jsonb("asked_collect").$type<Record<string, unknown>>(),
    spikeAlert: jsonb("spike_alert").$type<Record<string, unknown>>(),
    spikeAlertedAt: timestamp("spike_alerted_at", { withTimezone: true }).array().notNull().default(sql`'{}'::timestamptz[]`),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    sentBackNote: text("sent_back_note"),
    lastHeardAt: timestamp("last_heard_at", { withTimezone: true }),
    lastHeardHost: text("last_heard_host"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: text("archived_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    index("tracked_sites_list_idx").on(t.createdAt, t.id),
    index("tracked_sites_waiting_idx").on(t.askedAt).where(sql`asked_at IS NOT NULL`),
    index("tracked_sites_hosts_idx").using("gin", t.hosts).where(sql`archived_at IS NULL`),
  ],
);

export const revenueSettings = pgTable("revenue_settings", {
  id: text("id").primaryKey().default("default"),
  ruleEu: text("rule_eu").notNull().default("tell").$type<AskRule>(),
  ruleUk: text("rule_uk").notNull().default("tell").$type<AskRule>(),
  ruleElsewhere: text("rule_elsewhere").notNull().default("tell").$type<AskRule>(),
  ruleUnknown: text("rule_unknown").notNull().default("elsewhere").$type<UnknownRule>(),
  countTitle: text("count_title"),
  countBody: text("count_body"),
  rememberTitle: text("remember_title"),
  rememberBody: text("remember_body"),
  yesCount: text("yes_count"),
  yesRemember: text("yes_remember"),
  noLabel: text("no_label"),
  /** Null is Growth's default. */
  noticeTitle: text("notice_title"),
  noticeBody: text("notice_body"),
  yesNotice: text("yes_notice"),
  wordsVersion: text("words_version").notNull().default("default-3"),
  privacyUrl: text("privacy_url"),
  /** Null: kept until deleted; else 1 to 25 months. */
  visitsKeepMonths: integer("visits_keep_months"),
  joinFromEmail: boolean("join_from_email").notNull().default(true),
  tagEmailLinks: boolean("tag_email_links").notNull().default(true),
  keepClickIds: boolean("keep_click_ids").notNull().default(true),
  /** A browser's Global Privacy Control is a no to remembering and click ids. */
  honourGpc: boolean("honour_gpc").notNull().default(true),
  lookbackDays: integer("lookback_days").notNull().default(365),
  defaultModel: text("default_model").notNull().default("linear").$type<CreditModel>(),
  revenueSeenBy: text("revenue_seen_by").notNull().default("managers").$type<"managers" | "everyone">(),
  /**
   * Off, every remembered browser joined to a person lets forms and surveys know them; on, the remember question says
   * so in one more sentence and only a yes to it counts.
   */
  knownNeedsYes: boolean("known_needs_yes").notNull().default(false),
  knownLine: text("known_line"),
  askedRules: jsonb("asked_rules").$type<Record<string, unknown>>(),
  askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
  askedAt: timestamp("asked_at", { withTimezone: true }),
  askNote: text("ask_note"),
  sentBackNote: text("sent_back_note"),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const siteAnswersDays = pgTable(
  "site_answers_days",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    region: text("region").notNull().$type<RegionId>(),
    yes: integer("yes").notNull().default(0),
    no: integer("no").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day, t.region] })],
);

/** Email, Direct and Other are fixed. */
export const channels = pgTable(
  "channels",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    fixed: text("fixed").$type<"email" | "direct" | "other">(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("channels_name_live_key").on(sql`lower(${t.name})`).where(sql`archived_at IS NULL`),
    uniqueIndex("channels_fixed_key").on(t.fixed).where(sql`fixed IS NOT NULL`),
  ],
);

export const channelRules = pgTable(
  "channel_rules",
  {
    id: text("id").primaryKey(),
    position: integer("position").notNull(),
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "restrict" }),
    conditions: jsonb("conditions").$type<ChannelCondition[]>().notNull(),
  },
  (t) => [index("channel_rules_position_idx").on(t.position)],
);

/** Nothing about any visitor. */
export const sitePageDays = pgTable(
  "site_page_days",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    host: text("host").notNull(),
    path: text("path").notNull(),
    views: integer("views").notNull().default(0),
    arrivals: integer("arrivals").notNull().default(0),
    visitors: integer("visitors").notNull().default(0),
    entries: integer("entries").notNull().default(0),
    entryBounces: integer("entry_bounces").notNull().default(0),
    entrySeconds: bigint("entry_seconds", { mode: "number" }).notNull().default(0),
    exits: integer("exits").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day, t.host, t.path] })],
);

export const siteSourceDays = pgTable(
  "site_source_days",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    source: text("source").notNull().default(""),
    medium: text("medium").notNull().default(""),
    campaign: text("campaign").notNull().default(""),
    content: text("content").notNull().default(""),
    term: text("term").notNull().default(""),
    referrerHost: text("referrer_host").notNull().default(""),
    clickKind: text("click_kind").notNull().default(""),
    views: integer("views").notNull().default(0),
    arrivals: integer("arrivals").notNull().default(0),
    visitors: integer("visitors").notNull().default(0),
    visits: integer("visits").notNull().default(0),
    bounces: integer("bounces").notNull().default(0),
    visitSeconds: bigint("visit_seconds", { mode: "number" }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day, t.source, t.medium, t.campaign, t.content, t.term, t.referrerHost, t.clickKind] })],
);

/** `estimate_full`: a new visitor past the day's codes a server holds, counted as a page view only. */
export type DropReason =
  | "off"
  | "origin"
  | "program"
  | "prefetch"
  | "limit"
  | "busy"
  | "shape"
  | "remember"
  | "estimate_full"
  | "names"
  | "props"
  | "busy_events"
  | "busy_engagement";

export const siteDropDays = pgTable(
  "site_drop_days",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    reason: text("reason").notNull().$type<DropReason>(),
    dropped: integer("dropped").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.day, t.reason] })],
);

/** After its visitor's yes. */
export const siteVisitors = pgTable(
  "site_visitors",
  {
    id: text("id").primaryKey(),
    cookieDomain: text("cookie_domain"),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    /** Null: remembered on a notice where the visitor was told, never a yes. */
    saidYesAt: timestamp("said_yes_at", { withTimezone: true }).defaultNow(),
    yesRegion: text("yes_region").notNull().$type<RegionId>(),
    yesWords: text("yes_words").notNull(),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    joinedAt: timestamp("joined_at", { withTimezone: true }),
    joinedHow: text("joined_how").$type<"signup" | "email">(),
    claimsRefused: integer("claims_refused").notNull().default(0),
    /** Read only while `known_needs_yes` is on. */
    yesCoversForms: boolean("yes_covers_forms").notNull().default(false),
  },
  (t) => [index("site_visitors_contact_idx").on(t.contactId).where(sql`contact_id IS NOT NULL`), index("site_visitors_last_seen_idx").on(t.lastSeenAt).where(sql`contact_id IS NULL`)],
);

/** It ends after 30 minutes with nothing. */
export const siteVisits = pgTable(
  "site_visits",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    visitorId: text("visitor_id")
      .notNull()
      .references(() => siteVisitors.id, { onDelete: "cascade" }),
    siteId: text("site_id")
      .notNull()
      .references(() => trackedSites.id, { onDelete: "cascade" }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    landingHost: text("landing_host").notNull(),
    landingPath: text("landing_path").notNull(),
    referrerHost: text("referrer_host").notNull().default(""),
    source: text("source").notNull().default(""),
    medium: text("medium").notNull().default(""),
    campaign: text("campaign").notNull().default(""),
    content: text("content").notNull().default(""),
    term: text("term").notNull().default(""),
    clickKind: text("click_kind").notNull().default(""),
    clickId: text("click_id"),
    pages: integer("pages").notNull().default(1),
    paths: text("paths").array().notNull().default(sql`'{}'::text[]`),
    pageIds: text("page_ids").array().notNull().default(sql`'{}'::text[]`),
    fromClick: text("from_click"),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    fennecReportedAt: timestamp("fennec_reported_at", { withTimezone: true }),
    touchedAt: timestamp("touched_at", { withTimezone: true }),
    // Seconds from the start, aligned with `paths`.
    pathSecs: integer("path_secs").array().notNull().default(sql`'{}'::integer[]`),
    device: text("device").notNull().default(""),
    browser: text("browser").notNull().default(""),
    os: text("os").notNull().default(""),
  },
  (t) => [
    index("site_visits_visitor_idx").on(t.visitorId, t.lastAt),
    index("site_visits_contact_idx").on(t.contactId, t.startedAt).where(sql`contact_id IS NOT NULL`),
    index("site_visits_started_idx").on(t.startedAt),
    index("site_visits_open_idx").on(t.lastAt).where(sql`closed_at IS NULL`),
    index("site_visits_unreported_idx").on(t.startedAt).where(sql`fennec_reported_at IS NULL AND contact_id IS NOT NULL`),
    index("site_visits_untouched_idx").on(t.id).where(sql`touched_at IS NULL AND contact_id IS NOT NULL AND closed_at IS NOT NULL`),
    index("site_visits_last_at_idx").on(t.lastAt),
  ],
);

/** The one-use, ten-minute key an email link carries to the site: it names a contact, never by its id. */
export const emailJoinHandles = pgTable(
  "email_join_handles",
  {
    handle: text("handle").primaryKey(),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    linkId: text("link_id"),
    campaignId: text("campaign_id"),
    madeAt: timestamp("made_at", { withTimezone: true }).notNull().defaultNow(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (t) => [index("email_join_handles_made_idx").on(t.madeAt)],
);

export const visitObjections = pgTable("visit_objections", {
  contactId: text("contact_id")
    .primaryKey()
    .references(() => contacts.id, { onDelete: "cascade" }),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  how: text("how").notNull().$type<"person" | "manager">(),
  by: text("by").references(() => users.id, { onDelete: "set null" }),
});

export type TouchKind = "visit" | "email_click" | "signup" | "referral" | "booking";
export type TouchObjectKind = "campaign" | "journey" | "post" | "page" | "form" | "short_link" | "referral_program" | "blog_post";

/** Idempotent by `origin`, one a day by `same_day`. */
export const touches = pgTable(
  "touches",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true }).notNull(),
    day: date("day").notNull(),
    kind: text("kind").notNull().$type<TouchKind>(),
    source: text("source").notNull().default(""),
    medium: text("medium").notNull().default(""),
    campaign: text("campaign").notNull().default(""),
    content: text("content").notNull().default(""),
    term: text("term").notNull().default(""),
    referrerHost: text("referrer_host").notNull().default(""),
    clickKind: text("click_kind").notNull().default(""),
    objectKind: text("object_kind").$type<TouchObjectKind>(),
    objectId: text("object_id"),
    visitId: bigint("visit_id", { mode: "number" }).references(() => siteVisits.id, { onDelete: "set null" }),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    origin: text("origin").notNull().unique("touches_origin_key"),
    sameDay: text("same_day").notNull(),
    fennecReportedAt: timestamp("fennec_reported_at", { withTimezone: true }),
  },
  (t) => [
    index("touches_contact_idx").on(t.contactId, t.at),
    uniqueIndex("touches_same_day_key").on(t.contactId, t.day, t.sameDay),
    index("touches_at_idx").on(t.at),
    index("touches_unreported_idx").on(t.at).where(sql`fennec_reported_at IS NULL AND kind IN ('signup', 'referral')`),
  ],
);

export const campaignNames = pgTable(
  "campaign_names",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull(),
    label: text("label").notNull(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("campaign_names_live_slug_key").on(t.slug).where(sql`archived_at IS NULL`)],
);

export const touchCursors = pgTable("touch_cursors", {
  name: text("name").primaryKey().$type<"email_clicks">(),
  lastId: bigint("last_id", { mode: "number" }).notNull().default(0),
});

export const fennecDeals = pgTable(
  "fennec_deals",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    companyId: text("company_id"),
    companyName: text("company_name"),
    status: text("status").notNull().$type<"open" | "won" | "lost">(),
    valueMinor: bigint("value_minor", { mode: "number" }),
    currency: text("currency").notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    wonAt: timestamp("won_at", { withTimezone: true }),
    lostAt: timestamp("lost_at", { withTimezone: true }),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    contactFennecIds: text("contact_fennec_ids").array().notNull().default(sql`'{}'::text[]`),
    url: text("url").notNull(),
    isTest: boolean("is_test").notNull().default(false),
    fennecUpdatedAt: timestamp("fennec_updated_at", { withTimezone: true }).notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
    goneAt: timestamp("gone_at", { withTimezone: true }),
    pipelineId: text("pipeline_id"),
    stageId: text("stage_id"),
    stageEnteredAt: timestamp("stage_entered_at", { withTimezone: true }),
  },
  (t) => [
    index("fennec_deals_won_idx").on(t.status, t.wonAt),
    index("fennec_deals_open_stage_idx").on(t.stageId).where(sql`status = 'open'`),
    index("fennec_deals_contacts_idx").using("gin", t.contactFennecIds),
    index("fennec_deals_company_won_idx").on(t.companyId, t.wonAt).where(sql`status = 'won' AND NOT is_test AND gone_at IS NULL`),
  ],
);

export const fennecDealsState = pgTable("fennec_deals_state", {
  id: smallint("id").primaryKey().default(1),
  cursor: text("cursor"),
  readAt: timestamp("read_at", { withTimezone: true }),
  fullCursor: text("full_cursor"),
  fullStartedAt: timestamp("full_started_at", { withTimezone: true }),
  fullReadAt: timestamp("full_read_at", { withTimezone: true }),
  defaultCurrency: text("default_currency"),
  timeZone: text("time_zone"),
  trouble: text("trouble"),
  troubleSince: timestamp("trouble_since", { withTimezone: true }),
  deals: integer("deals").notNull().default(0),
  won: integer("won").notNull().default(0),
});

/** Also filled by triggers on touches. */
export const dealCreditDue = pgTable(
  "deal_credit_due",
  {
    dealId: text("deal_id").primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("deal_credit_due_at_idx").on(t.at, t.dealId)],
);

export const dealPaths = pgTable(
  "deal_paths",
  {
    dealId: text("deal_id")
      .primaryKey()
      .references(() => fennecDeals.id, { onDelete: "cascade" }),
    touches: integer("touches").notNull(),
    firstAt: timestamp("first_at", { withTimezone: true }),
    lastAt: timestamp("last_at", { withTimezone: true }),
    kind: text("kind").notNull().$type<"brought" | "helped" | "none">(),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("deal_paths_kind_idx").on(t.kind)],
);

export const dealCredit = pgTable(
  "deal_credit",
  {
    dealId: text("deal_id")
      .notNull()
      .references(() => dealPaths.dealId, { onDelete: "cascade" }),
    model: text("model").notNull().$type<"first" | "last" | "linear">(),
    touchId: bigint("touch_id", { mode: "number" })
      .notNull()
      .references(() => touches.id, { onDelete: "cascade" }),
    share: numeric("share", { precision: 9, scale: 8 }).notNull(),
    valueMinor: numeric("value_minor", { precision: 24, scale: 4 }),
  },
  (t) => [primaryKey({ columns: [t.dealId, t.model, t.touchId] }), index("deal_credit_touch_idx").on(t.touchId), index("deal_credit_model_idx").on(t.model, t.dealId)],
);

export const marketingCosts = pgTable(
  "marketing_costs",
  {
    id: text("id").primaryKey(),
    fromDay: date("from_day").notNull(),
    toDay: date("to_day").notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "restrict" }),
    campaignSlug: text("campaign_slug"),
    objectKind: text("object_kind"),
    objectId: text("object_id"),
    note: text("note"),
    source: text("source").notNull().default("manual").$type<"manual" | "paid">(),
    externalRef: text("external_ref"),
    /** A recorded cost a person counts as well as ad spend read on its channel and days. */
    countWithAds: boolean("count_with_ads").notNull().default(false),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("marketing_costs_external_ref_key").on(t.externalRef).where(sql`external_ref IS NOT NULL`),
    index("marketing_costs_span_idx").on(t.fromDay, t.toDay).where(sql`removed_at IS NULL`),
    index("marketing_costs_ads_by_channel_idx").on(t.channelId, t.fromDay).where(sql`source = 'paid' AND removed_at IS NULL`),
  ],
);

/** Until the sign-up is confirmed. */
export const signupJoins = pgTable("signup_joins", {
  signupId: text("signup_id").primaryKey(),
  visitorId: text("visitor_id"),
  made: boolean("made").notNull().default(false),
  pending: boolean("pending").notNull().default(false),
});

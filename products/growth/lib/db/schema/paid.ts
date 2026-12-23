import { sql } from "drizzle-orm";
import { bigint, boolean, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { contacts, segments } from "./audience";
import { formSignups } from "./forms";

/** Mirrors the paid migrations: change both together. */

export type AdsAnswer = "yes" | "no";
export type AdsSource = "form" | "preferences" | "member" | "fennec" | "tool" | "gpc" | "kept";
/** Who may be sent to an ad platform (lib/paid/permission.ts). */
export type AdsRule = "said_yes" | "customers_unless_no" | "unless_no";
/** A platform a person's yes can name, as the question's words named it. */
export type AdsNamed = "google_ads" | "meta_ads" | "linkedin_ads" | "microsoft_ads";
/** Never an IP address. */
export type AdsEvidence = Record<string, string | number | boolean | null>;

/** Append-only, written only by lib/paid/permission.ts. */
export const adPermissionEvents = pgTable(
  "ad_permission_events",
  {
    id: text("id").primaryKey(),
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity(),
    contactId: text("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    answer: text("answer").notNull().$type<AdsAnswer>(),
    source: text("source").notNull().$type<AdsSource>(),
    evidence: jsonb("evidence").$type<AdsEvidence>().notNull().default({}),
    named: text("named").array().$type<AdsNamed[]>().notNull().default([]),
    actorId: text("actor_id").references(() => users.id, { onDelete: "set null" }),
    byTool: boolean("by_tool").notNull().default(false),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ad_permission_events_contact_idx").on(t.contactId, t.seq.desc())],
);

/** No row: never asked. */
export const adPermissions = pgTable(
  "ad_permissions",
  {
    contactId: text("contact_id").primaryKey().references(() => contacts.id, { onDelete: "cascade" }),
    answer: text("answer").notNull().$type<AdsAnswer>(),
    named: text("named").array().$type<AdsNamed[]>().notNull().default([]),
    eventId: text("event_id").notNull(),
    since: timestamp("since", { withTimezone: true }).notNull(),
  },
  (t) => [index("ad_permissions_answer_idx").on(t.answer, t.contactId)],
);

export const adSettings = pgTable("ad_settings", {
  id: text("id").primaryKey().default("default"),
  audienceRule: text("audience_rule").notNull().default("unless_no").$type<AdsRule>(),
  conversionRule: text("conversion_rule").notNull().default("unless_no").$type<AdsRule>(),
  ruleReason: text("rule_reason"),
  ruleSetBy: text("rule_set_by").references(() => users.id, { onDelete: "set null" }),
  ruleSetAt: timestamp("rule_set_at", { withTimezone: true }),
  question: text("question"),
  questionVersion: integer("question_version").notNull().default(1),
  syncAt: text("sync_at").notNull().default("05:00"),
  /** Null until a person saves one: the sync runs on UTC meanwhile. */
  syncZone: text("sync_zone"),
  signupCursor: bigint("signup_cursor", { mode: "number" }).notNull().default(0),
  removalCursorAt: timestamp("removal_cursor_at", { withTimezone: true }),
  /** New words a tool asked for ('' for the default words). */
  questionAsked: text("question_asked"),
  questionAskedBy: text("question_asked_by").references(() => users.id, { onDelete: "set null" }),
  questionAskedAt: timestamp("question_asked_at", { withTimezone: true }),
  fennecCursor: text("fennec_cursor"),
  /** Off: a yes covers every platform. */
  yesNamesOnly: boolean("yes_names_only").notNull().default(false),
  /** Under a wider rule, people in the EEA, the UK and Switzerland are left out unless they said yes. */
  leaveOutEea: boolean("leave_out_eea").notNull().default(false),
  /** Off: kept from every sign-up without a privacy signal or a no. */
  clickIdsYesOnly: boolean("click_ids_yes_only").notNull().default(false),
  /** Every batch added to a Meta list carries Meta's Limited Data Use option. */
  metaLimitedDataUse: boolean("meta_limited_data_use").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const adQuestionVersions = pgTable("ad_question_versions", {
  version: integer("version").primaryKey(),
  words: text("words").notNull(),
  named: text("named").array().$type<AdsNamed[]>().notNull(),
  madeAt: timestamp("made_at", { withTimezone: true }).notNull().defaultNow(),
});

export type ClickKind = "gclid" | "gbraid" | "wbraid" | "fbc" | "li_fat_id" | "msclkid";
export type ClickSource = "page" | "hosted" | "embed" | "site" | "fennec" | "pampas";

/** Kept 90 days. */
export const adClicks = pgTable(
  "ad_clicks",
  {
    id: text("id").primaryKey(),
    contactId: text("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().$type<ClickKind>(),
    value: text("value").notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
    source: text("source").notNull().$type<ClickSource>(),
    sourceRef: text("source_ref"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("ad_clicks_contact_kind_value_key").on(t.contactId, t.kind, t.value),
    index("ad_clicks_contact_idx").on(t.contactId, t.seenAt.desc()),
    index("ad_clicks_sweep_idx").on(t.seenAt),
  ],
);

export interface WaitingClick {
  kind: ClickKind;
  value: string;
  seen_at: string;
}

/** Until the sign-up is confirmed. */
export const adSignupWaits = pgTable(
  "ad_signup_waits",
  {
    signupId: text("signup_id").primaryKey().references(() => formSignups.id, { onDelete: "cascade" }),
    contactId: text("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    answer: text("answer").$type<AdsAnswer>(),
    evidence: jsonb("evidence").$type<AdsEvidence>().notNull().default({}),
    named: text("named").array().$type<AdsNamed[]>().notNull().default([]),
    clicks: jsonb("clicks").$type<WaitingClick[]>().notNull().default([]),
    clickSource: text("click_source").notNull().$type<Exclude<ClickSource, "fennec">>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ad_signup_waits_created_idx").on(t.createdAt)],
);

/** `zernio`: one key reaches the ad accounts the company linked there. The practice platform never leaves the box. */
export type AdConnectionPlatform = "google" | "meta" | "linkedin" | "microsoft" | "practice" | "zernio";
/** A practice account's is the one it stands in for; a Zernio account's the one it is on. */
export type AdAccountPlatform = Exclude<AdConnectionPlatform, "practice" | "zernio">;
export type AdAccountUse = "audiences" | "conversions" | "spend";
export type AdAccountState = "ready" | "needs_terms" | "not_eligible" | "exclusions_only" | "broken" | "removed";

export const adPlatformApps = pgTable("ad_platform_apps", {
  id: text("id").primaryKey(),
  platform: text("platform").notNull().unique("ad_platform_apps_platform_key").$type<"microsoft" | "linkedin" | "meta" | "zernio">(),
  clientId: text("client_id").notNull().default(""),
  secretBox: text("secret_box"),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  state: text("state").notNull().default("unchecked").$type<"unchecked" | "works" | "refused">(),
  stateDetail: text("state_detail"),
  checkedAt: timestamp("checked_at", { withTimezone: true }),
  setBy: text("set_by").references(() => users.id, { onDelete: "set null" }),
  setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
});

export const adConnections = pgTable("ad_connections", {
  id: text("id").primaryKey(),
  platform: text("platform").notNull().$type<AdConnectionPlatform>(),
  kind: text("kind").notNull().$type<"sign_in" | "conversions_token" | "service_key">(),
  label: text("label").notNull(),
  credentialBox: text("credential_box"),
  scopes: text("scopes").array().notNull().default(sql`'{}'::text[]`),
  tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
  grantExpiresAt: timestamp("grant_expires_at", { withTimezone: true }),
  state: text("state").notNull().default("connected").$type<"connected" | "broken" | "disconnected">(),
  brokenReason: text("broken_reason"),
  brokenAt: timestamp("broken_at", { withTimezone: true }),
  warnedAt: timestamp("warned_at", { withTimezone: true }),
  checkedAt: timestamp("checked_at", { withTimezone: true }),
  connectedBy: text("connected_by").references(() => users.id, { onDelete: "set null" }),
  connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
  disconnectedBy: text("disconnected_by").references(() => users.id, { onDelete: "set null" }),
  disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
});

export const adAccounts = pgTable(
  "ad_accounts",
  {
    id: text("id").primaryKey(),
    connectionId: text("connection_id").notNull().references(() => adConnections.id, { onDelete: "cascade" }),
    platform: text("platform").notNull().$type<AdAccountPlatform>(),
    remoteId: text("remote_id").notNull(),
    loginId: text("login_id"),
    name: text("name").notNull(),
    currency: text("currency"),
    timeZone: text("time_zone"),
    uses: text("uses").array().$type<AdAccountUse[]>().notNull().default(sql`'{audiences,conversions,spend}'::text[]`),
    termsAcceptedBy: text("terms_accepted_by").references(() => users.id, { onDelete: "set null" }),
    termsAcceptedAt: timestamp("terms_accepted_at", { withTimezone: true }),
    state: text("state").notNull().default("ready").$type<AdAccountState>(),
    stateDetail: text("state_detail"),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    /** From when a history still importing is read again. */
    spendReadAt: timestamp("spend_read_at", { withTimezone: true }),
    spendAskedAt: timestamp("spend_asked_at", { withTimezone: true }),
    spendPendingFrom: date("spend_pending_from"),
    addedBy: text("added_by").references(() => users.id, { onDelete: "set null" }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("ad_accounts_live_key").on(t.platform, t.remoteId).where(sql`state <> 'removed'`), index("ad_accounts_connection_idx").on(t.connectionId)],
);

export const adConnectStates = pgTable(
  "ad_connect_states",
  {
    nonce: text("nonce").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(),
    connectionId: text("connection_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    /** Sealed: the grant the chooser reads, until it is used. */
    grantBox: text("grant_box"),
  },
  (t) => [index("ad_connect_states_created_idx").on(t.createdAt)],
);

export type AudienceKind = "people" | "companies";
export type AudienceState = "draft" | "waiting" | "live" | "paused" | "removed";
export type DestinationState = "pending" | "sending" | "in_step" | "building" | "too_small" | "paused" | "failed" | "removed";
/** The rules as they were (or the frozen segment), and the rest of what the fingerprint holds. */
export interface ReleasedAudience {
  segment: { id: string; kind: "dynamic" | "frozen"; rules: unknown; frozenFrom: string | null };
  kind: AudienceKind;
  accountIds: string[];
  sendNames: boolean;
  rule: AdsRule;
  /** Absent in a copy released before the setting: it did. */
  namedOnly?: boolean;
  /** Absent in a copy released before the setting: they were. */
  leaveOutEea?: boolean;
  questionVersion: number;
}

export const adAudiences = pgTable(
  "ad_audiences",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    segmentId: text("segment_id").notNull().references(() => segments.id),
    kind: text("kind").notNull().$type<AudienceKind>(),
    /** LinkedIn takes names beside the hashed address. */
    sendNames: boolean("send_names").notNull().default(true),
    state: text("state").notNull().default("draft").$type<AudienceState>(),
    version: integer("version").notNull().default(1),
    released: jsonb("released").$type<ReleasedAudience>(),
    releasedFingerprint: text("released_fingerprint"),
    releasedBy: text("released_by").references(() => users.id, { onDelete: "set null" }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedCount: integer("released_count"),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedByAgent: boolean("asked_by_agent").notNull().default(false),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    askedFor: text("asked_for").$type<"start" | "new_rules" | "resume">(),
    askedFingerprint: text("asked_fingerprint"),
    sentBackReason: text("sent_back_reason"),
    sentBackBy: text("sent_back_by").references(() => users.id, { onDelete: "set null" }),
    sentBackAt: timestamp("sent_back_at", { withTimezone: true }),
    guardedAt: timestamp("guarded_at", { withTimezone: true }),
    /** The size a person may accept. */
    guardedCount: integer("guarded_count"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [index("ad_audiences_waiting_idx").on(t.askedAt).where(sql`asked_at IS NOT NULL`)],
);

export const adAudienceDestinations = pgTable(
  "ad_audience_destinations",
  {
    audienceId: text("audience_id").notNull().references(() => adAudiences.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull().references(() => adAccounts.id),
    remoteListId: text("remote_list_id"),
    state: text("state").notNull().default("pending").$type<DestinationState>(),
    sizeWords: text("size_words"),
    sizeValue: integer("size_value"),
    sizeReadAt: timestamp("size_read_at", { withTimezone: true }),
    failureKind: text("failure_kind"),
    failureDetail: text("failure_detail"),
    failureTold: text("failure_told"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    syncRequestedAt: timestamp("sync_requested_at", { withTimezone: true }),
    syncStartedAt: timestamp("sync_started_at", { withTimezone: true }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    /** Its removal was refused for the key or sign-in, and is owed: tried again under a sign-in that stands. */
    removeOwedAt: timestamp("remove_owed_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.audienceId, t.accountId] })],
);

export const adAudiencePeople = pgTable(
  "ad_audience_people",
  {
    audienceId: text("audience_id").notNull(),
    accountId: text("account_id").notNull(),
    memberKey: text("member_key").notNull(),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    sent: jsonb("sent").$type<Record<string, string>>().notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    removing: boolean("removing").notNull().default(false),
    removingSince: timestamp("removing_since", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.audienceId, t.accountId, t.memberKey] }),
    foreignKey({ columns: [t.audienceId, t.accountId], foreignColumns: [adAudienceDestinations.audienceId, adAudienceDestinations.accountId] }).onDelete("cascade"),
    index("ad_audience_people_contact_idx").on(t.contactId).where(sql`contact_id IS NOT NULL`),
    index("ad_audience_people_removing_idx").on(t.audienceId, t.accountId).where(sql`removing`),
  ],
);

export const adAudienceRuns = pgTable(
  "ad_audience_runs",
  {
    id: text("id").primaryKey(),
    audienceId: text("audience_id").notNull().references(() => adAudiences.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    why: text("why").notNull().$type<"release" | "daily" | "asked" | "removal" | "remake">(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    added: integer("added").notNull().default(0),
    removed: integer("removed").notNull().default(0),
    held: integer("held").notNull().default(0),
    unusable: integer("unusable").notNull().default(0),
    leftOut: jsonb("left_out").$type<Record<string, number>>().notNull().default({}),
    outcome: text("outcome").$type<"done" | "partial" | "failed" | "guarded">(),
    failureKind: text("failure_kind"),
  },
  (t) => [index("ad_audience_runs_idx").on(t.audienceId, t.startedAt.desc())],
);

/** People a tool changed who match a live audience, held for a person. */
export const adAudienceHeld = pgTable(
  "ad_audience_held",
  {
    audienceId: text("audience_id").notNull().references(() => adAudiences.id, { onDelete: "cascade" }),
    contactId: text("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    heldAt: timestamp("held_at", { withTimezone: true }).notNull().defaultNow(),
    letInBy: text("let_in_by").references(() => users.id, { onDelete: "set null" }),
    letInAt: timestamp("let_in_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.audienceId, t.contactId] })],
);

export type ConversionSource = "signup" | "lead" | "deal_won";
export type ConversionValueRule = "none" | "fixed" | "deal";
export type ConversionState = "draft" | "waiting" | "live" | "paused" | "archived";
export type ConversionAsk = "start" | "release_changes" | "resume" | "past_events";
export interface ConversionTarget {
  id: string;
  eventName: string;
}
/** With the rule for conversions then in force. */
export interface ReleasedConversion {
  source: ConversionSource;
  forms: string[];
  value: { rule: ConversionValueRule; minor: number | null; currency: string | null };
  destinations: Array<{ accountId: string; target: ConversionTarget }>;
  rule: AdsRule;
  namedOnly: boolean;
  leaveOutEea: boolean;
  questionVersion: number;
}

export const adConversions = pgTable(
  "ad_conversions",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    source: text("source").notNull().$type<ConversionSource>(),
    sourceFilter: jsonb("source_filter").$type<{ forms?: string[] }>().notNull().default({}),
    valueRule: text("value_rule").notNull().default("none").$type<ConversionValueRule>(),
    fixedValueMinor: bigint("fixed_value_minor", { mode: "number" }),
    fixedCurrency: text("fixed_currency"),
    state: text("state").notNull().default("draft").$type<ConversionState>(),
    released: jsonb("released").$type<ReleasedConversion>(),
    releasedFingerprint: text("released_fingerprint"),
    releasedBy: text("released_by").references(() => users.id, { onDelete: "set null" }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    startedFrom: timestamp("started_from", { withTimezone: true }),
    pastFrom: timestamp("past_from", { withTimezone: true }),
    /** The collector reads the deals that changed since. */
    dealsReadAt: timestamp("deals_read_at", { withTimezone: true }),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedByAgent: boolean("asked_by_agent").notNull().default(false),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askedWhat: text("asked_what").$type<ConversionAsk>(),
    askedFingerprint: text("asked_fingerprint"),
    askNote: text("ask_note"),
    askCount: integer("ask_count"),
    /** The digest of the sends an ask counted, so its release lets go that set alone. */
    askedDigest: text("asked_digest"),
    sentBackReason: text("sent_back_reason"),
    sentBackBy: text("sent_back_by").references(() => users.id, { onDelete: "set null" }),
    sentBackAt: timestamp("sent_back_at", { withTimezone: true }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ad_conversions_waiting_idx").on(t.askedAt).where(sql`asked_at IS NOT NULL`)],
);

export const adConversionDestinations = pgTable(
  "ad_conversion_destinations",
  {
    conversionId: text("conversion_id").notNull().references(() => adConversions.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull().references(() => adAccounts.id),
    target: jsonb("target").$type<ConversionTarget>().notNull(),
    targetName: text("target_name").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.conversionId, t.accountId] })],
);

export type ConversionEventKind = "happened" | "taken_back" | "value_changed";

export const adConversionEvents = pgTable(
  "ad_conversion_events",
  {
    id: text("id").primaryKey(),
    conversionId: text("conversion_id").notNull().references(() => adConversions.id, { onDelete: "cascade" }),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    sourceRef: text("source_ref").notNull(),
    kind: text("kind").notNull().$type<ConversionEventKind>(),
    occurrence: integer("occurrence").notNull().default(1),
    happenedAt: timestamp("happened_at", { withTimezone: true }).notNull(),
    valueMinor: bigint("value_minor", { mode: "number" }),
    currency: text("currency"),
    title: text("title"),
    pageUrl: text("page_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("ad_conversion_events_once").on(t.conversionId, t.sourceRef, t.kind, t.occurrence),
    index("ad_conversion_events_idx").on(t.conversionId, t.happenedAt.desc()),
    index("ad_conversion_events_contact_idx").on(t.contactId).where(sql`contact_id IS NOT NULL`),
  ],
);

/** `checking`: Zernio is retrying it (or answered in doubt); read back once its wait is over, never sent again. */
export type ConversionSendState = "waiting" | "due" | "checking" | "sent" | "not_sent" | "refused" | "failed";

export const adConversionSends = pgTable(
  "ad_conversion_sends",
  {
    eventId: text("event_id").notNull().references(() => adConversionEvents.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    state: text("state").notNull().$type<ConversionSendState>(),
    matchedBy: text("matched_by").array().notNull().default(sql`'{}'::text[]`),
    reason: text("reason"),
    sendAfter: timestamp("send_after", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    platformDetail: text("platform_detail"),
    attempts: integer("attempts").notNull().default(0),
    /** A send job's hold on the row; a job that died lets go when it passes. */
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    /** It happened before the start and a person sent it on; never held back again. */
    pastReleasedAt: timestamp("past_released_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.accountId] }), index("ad_conversion_sends_due_idx").on(t.accountId, t.sendAfter).where(sql`state IN ('waiting', 'due', 'checking')`)],
);

export const adCampaigns = pgTable(
  "ad_campaigns",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull().references(() => adAccounts.id, { onDelete: "cascade" }),
    remoteId: text("remote_id").notNull(),
    name: text("name").notNull(),
    status: text("status"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    /** Null: Growth's own guess. */
    tagsSetBy: text("tags_set_by").references(() => users.id, { onDelete: "set null" }),
    firstSeen: date("first_seen").notNull(),
    lastSeen: date("last_seen").notNull(),
  },
  (t) => [unique("ad_campaigns_account_remote_key").on(t.accountId, t.remoteId), index("ad_campaigns_tags_idx").using("gin", t.tags)],
);

/** In the account's own currency (millionths). */
export const adSpendDays = pgTable(
  "ad_spend_days",
  {
    accountId: text("account_id").notNull().references(() => adAccounts.id, { onDelete: "cascade" }),
    campaignRemoteId: text("campaign_remote_id").notNull(),
    day: date("day").notNull(),
    currency: text("currency").notNull(),
    costMicros: bigint("cost_micros", { mode: "bigint" }).notNull(),
    impressions: bigint("impressions", { mode: "number" }),
    clicks: bigint("clicks", { mode: "number" }),
    readAt: timestamp("read_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.campaignRemoteId, t.day] }), index("ad_spend_days_day_idx").on(t.day, t.accountId)],
);

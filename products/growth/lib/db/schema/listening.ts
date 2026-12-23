import { sql } from "drizzle-orm";
import { bigint, boolean, date, index, integer, jsonb, numeric, pgTable, primaryKey, smallint, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { posts, socialAccounts } from "./social";

/** Mirrors the listening migrations: change both together. */

export type WatchKind = "company" | "product" | "rival" | "topic";
export type TermKind = "word" | "phrase" | "hashtag" | "domain" | "handle";
export interface StoredTerm {
  t: TermKind;
  v: string;
  network?: string;
}
export type ToInbox = "all" | "unhappy" | "intents" | "none";
export type WatchState = "on" | "paused" | "archived";
export type MentionKind = "mention" | "comment" | "addressed" | "review" | "message";
export type Mood = "positive" | "neutral" | "negative" | "mixed" | "off_topic";
export type MentionStatus = "open" | "done" | "dismissed";
export type ListeningSourceState = "ok" | "needs_setup" | "slowed" | "failing" | "unreadable";
export type OwnReadingState = "ok" | "needs_permission" | "cannot_read" | "failing";
export type AnswerBy = "anyone" | "managers";

export const watchItems = pgTable("watch_items", {
  id: text("id").primaryKey(),
  kind: text("kind").$type<WatchKind>().notNull(),
  name: text("name").notNull(),
  terms: jsonb("terms").$type<StoredTerm[]>().notNull().default([]),
  exclude: jsonb("exclude").$type<Array<{ v: string }>>().notNull().default([]),
  accountIds: text("account_ids").array().notNull().default(sql`'{}'::text[]`),
  languages: text("languages").array().notNull().default(sql`'{}'::text[]`),
  sources: text("sources").array().notNull().default(sql`'{}'::text[]`),
  inboxIntents: text("inbox_intents").array().notNull().default(sql`'{}'::text[]`),
  toInbox: text("to_inbox").$type<ToInbox>().notNull().default("all"),
  state: text("state").$type<WatchState>().notNull().default("on"),
  position: integer("position").notNull().default(0),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const listeningSources = pgTable("listening_sources", {
  id: text("id").primaryKey(),
  kind: text("kind").$type<"pull" | "push">().notNull().default("pull"),
  label: text("label").notNull(),
  isOn: boolean("is_on").notNull().default(false),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  credentialBox: text("credential_box"),
  keepHours: integer("keep_hours"),
  sendsToAi: boolean("sends_to_ai").notNull().default(true),
  cursors: jsonb("cursors").$type<Record<string, unknown>>().notNull().default({}),
  everyMinutes: smallint("every_minutes").notNull(),
  nextReadAt: timestamp("next_read_at", { withTimezone: true }),
  state: text("state").$type<ListeningSourceState>().notNull().default("ok"),
  stateDetail: text("state_detail"),
  slowedUntil: timestamp("slowed_until", { withTimezone: true }),
  lastReadAt: timestamp("last_read_at", { withTimezone: true }),
  lastFound: integer("last_found").notNull().default(0),
  callsToday: integer("calls_today").notNull().default(0),
  callsDay: date("calls_day"),
  changedBy: text("changed_by").references(() => users.id, { onDelete: "set null" }),
  changedAt: timestamp("changed_at", { withTimezone: true }),
});

export const listeningFeeds = pgTable("listening_feeds", {
  id: text("id").primaryKey(),
  url: text("url").notNull().unique("listening_feeds_url_key"),
  title: text("title").notNull().default(""),
  etag: text("etag"),
  lastModified: text("last_modified"),
  state: text("state").$type<"ok" | "failing" | "not_a_feed">().notNull().default("ok"),
  stateDetail: text("state_detail"),
  lastReadAt: timestamp("last_read_at", { withTimezone: true }),
  addedBy: text("added_by").references(() => users.id, { onDelete: "set null" }),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
});

export const listeningAccounts = pgTable("listening_accounts", {
  accountId: text("account_id")
    .primaryKey()
    .references(() => socialAccounts.id, { onDelete: "cascade" }),
  isOn: boolean("is_on").notNull().default(true),
  cursor: jsonb("cursor").$type<Record<string, unknown>>().notNull().default({}),
  state: text("state").$type<OwnReadingState>().notNull().default("ok"),
  stateDetail: text("state_detail"),
  everyMinutes: smallint("every_minutes").notNull().default(5),
  nextReadAt: timestamp("next_read_at", { withTimezone: true }),
  lastReadAt: timestamp("last_read_at", { withTimezone: true }),
});

/** Its words go with the sweep. */
export interface MentionParent {
  remote_id: string;
  url: string;
  words?: string | null;
  author_name?: string | null;
}
/** Ids and addresses only. */
export interface MentionFennec {
  kind: "lead" | "note";
  lead_id?: string;
  contact_id: string;
  url: string;
  by: string;
  at: string;
}
/** Ids and addresses only. */
export interface MentionSupport {
  conversation_id: string;
  url: string;
  by: string;
  at: string;
}

export const mentions = pgTable(
  "mentions",
  {
    id: text("id").primaryKey(),
    source: text("source").notNull(),
    network: text("network"),
    kind: text("kind").$type<MentionKind>().notNull(),
    remoteId: text("remote_id").notNull(),
    url: text("url").notNull(),
    urlKey: text("url_key"),
    alsoOn: text("also_on").array().notNull().default(sql`'{}'::text[]`),
    title: text("title"),
    words: text("words"),
    lang: text("lang"),
    authorName: text("author_name"),
    authorHandle: text("author_handle"),
    authorUrl: text("author_url"),
    authorKey: text("author_key"),
    outlet: text("outlet"),
    accountId: text("account_id").references(() => socialAccounts.id, { onDelete: "set null" }),
    postId: text("post_id").references(() => posts.id, { onDelete: "set null" }),
    parent: jsonb("parent").$type<MentionParent | null>(),
    threadRoot: text("thread_root"),
    watchItemIds: text("watch_item_ids").array().notNull().default(sql`'{}'::text[]`),
    matched: jsonb("matched").$type<Array<{ item: string; term: string }>>().notNull().default([]),
    reach: jsonb("reach").$type<Record<string, number> | null>(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    heardAt: timestamp("heard_at", { withTimezone: true }).notNull().defaultNow(),
    mood: text("mood").$type<Mood | null>(),
    intent: text("intent"),
    moodAbout: text("mood_about").references(() => watchItems.id, { onDelete: "set null" }),
    moodBy: text("mood_by").$type<"ai" | "person" | null>(),
    moodAi: text("mood_ai"),
    moodSetBy: text("mood_set_by").references(() => users.id, { onDelete: "set null" }),
    moodAt: timestamp("mood_at", { withTimezone: true }),
    readRun: text("read_run"),
    sampledOut: boolean("sampled_out").notNull().default(false),
    /** Runs that ended without a reading this mention was in: tried once more, then left "Not read". */
    aiTries: smallint("ai_tries").notNull().default(0),
    inInbox: boolean("in_inbox").notNull().default(false),
    status: text("status").$type<MentionStatus>().notNull().default("open"),
    assigneeId: text("assignee_id").references(() => users.id, { onDelete: "set null" }),
    assignedBy: text("assigned_by").references(() => users.id, { onDelete: "set null" }),
    assignedAt: timestamp("assigned_at", { withTimezone: true }),
    manualAnswerBy: text("manual_answer_by").references(() => users.id, { onDelete: "set null" }),
    manualAnswerAt: timestamp("manual_answer_at", { withTimezone: true }),
    manualAnswerUrl: text("manual_answer_url"),
    doneBy: text("done_by").references(() => users.id, { onDelete: "set null" }),
    doneAt: timestamp("done_at", { withTimezone: true }),
    inboxAt: timestamp("inbox_at", { withTimezone: true }),
    fennec: jsonb("fennec").$type<MentionFennec[] | null>(),
    support: jsonb("support").$type<MentionSupport | null>(),
    ideaBy: text("idea_by").references(() => users.id, { onDelete: "set null" }),
    ideaAt: timestamp("idea_at", { withTimezone: true }),
    ideaNote: text("idea_note"),
    ideaUsedAt: timestamp("idea_used_at", { withTimezone: true }),
    quoteBy: text("quote_by").references(() => users.id, { onDelete: "set null" }),
    quoteAt: timestamp("quote_at", { withTimezone: true }),
    wordsUntil: timestamp("words_until", { withTimezone: true }).notNull(),
    nameUntil: timestamp("name_until", { withTimezone: true }),
    deletedAtSource: timestamp("deleted_at_source", { withTimezone: true }),
  },
  (t) => [
    unique("mentions_source_remote_id_key").on(t.source, t.remoteId),
    uniqueIndex("mentions_url_key").on(t.urlKey).where(sql`url_key IS NOT NULL`),
    uniqueIndex("mentions_network_remote").on(t.network, t.remoteId).where(sql`network IS NOT NULL`),
    index("mentions_inbox_idx").on(t.status, t.inboxAt).where(sql`in_inbox`),
    index("mentions_assignee_idx").on(t.assigneeId).where(sql`in_inbox AND status = 'open'`),
    index("mentions_heard_idx").on(t.heardAt.desc(), t.id.desc()),
    index("mentions_items_idx").using("gin", t.watchItemIds),
    index("mentions_unread_idx").on(t.heardAt).where(sql`mood IS NULL AND NOT sampled_out AND words IS NOT NULL`),
    index("mentions_sweep_idx").on(t.wordsUntil).where(sql`words IS NOT NULL`),
    index("mentions_author_idx").on(t.authorKey).where(sql`author_key IS NOT NULL`),
  ],
);

export const mentionDays = pgTable(
  "mention_days",
  {
    day: date("day").notNull(),
    watchItemId: text("watch_item_id")
      .notNull()
      .references(() => watchItems.id, { onDelete: "cascade" }),
    source: text("source").notNull(),
    mentions: integer("mentions").notNull().default(0),
    positive: integer("positive").notNull().default(0),
    neutral: integer("neutral").notNull().default(0),
    negative: integer("negative").notNull().default(0),
    mixed: integer("mixed").notNull().default(0),
    offTopic: integer("off_topic").notNull().default(0),
    read: integer("read").notNull().default(0),
    setByPerson: integer("set_by_person").notNull().default(0),
    sampled: boolean("sampled").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.day, t.watchItemId, t.source] })],
);

export const listeningForgotten = pgTable("listening_forgotten", {
  authorKey: text("author_key").primaryKey(),
  shownAs: text("shown_as").notNull(),
  forgottenBy: text("forgotten_by").references(() => users.id, { onDelete: "set null" }),
  forgottenAt: timestamp("forgotten_at", { withTimezone: true }).notNull().defaultNow(),
});

export const listeningSettings = pgTable("listening_settings", {
  id: text("id").primaryKey().default("default"),
  intents: text("intents").array().notNull().default(sql`'{}'::text[]`),
  watchItemsLimit: integer("watch_items_limit").notNull().default(30),
  watchWordsLimit: integer("watch_words_limit").notNull().default(100),
  aiOn: boolean("ai_on").notNull().default(true),
  aiMonthLimitMicro: bigint("ai_month_limit_micro", { mode: "number" }).notNull().default(5_000_000),
  aiDailyPerItem: integer("ai_daily_per_item").notNull().default(200),
  keepDays: smallint("keep_days").notNull().default(365),
  answerBy: text("answer_by").$type<AnswerBy>().notNull().default("anyone"),
  replyLineMinutes: integer("reply_line_minutes").notNull().default(240),
  breachMinutes: integer("breach_minutes").notNull().default(1440),
  fennecLeadSource: text("fennec_lead_source").notNull().default(""),
  exportLeaveOutWho: boolean("export_leave_out_who").notNull().default(false),
  authorsNameOnly: boolean("authors_name_only").notNull().default(false),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type ReplyState = "draft" | "waiting" | "queued" | "sending" | "sent" | "failed" | "unknown";

export const inboxNotes = pgTable(
  "inbox_notes",
  {
    id: text("id").primaryKey(),
    mentionId: text("mention_id")
      .notNull()
      .references(() => mentions.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    byId: text("by_id").references(() => users.id, { onDelete: "set null" }),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("inbox_notes_mention_idx").on(t.mentionId, t.at)],
);

export const replies = pgTable(
  "replies",
  {
    id: text("id").primaryKey(),
    mentionId: text("mention_id")
      .notNull()
      .references(() => mentions.id, { onDelete: "cascade" }),
    accountId: text("account_id")
      .notNull()
      .references(() => socialAccounts.id),
    route: text("route").$type<"direct" | "service" | "fake" | null>(),
    text: text("text").notNull().default(""),
    version: integer("version").notNull().default(1),
    state: text("state").$type<ReplyState>().notNull().default("draft"),
    key: text("key"),
    stage: jsonb("stage").$type<Record<string, unknown>>().notNull().default({}),
    attempts: smallint("attempts").notNull().default(0),
    firstAttemptAt: timestamp("first_attempt_at", { withTimezone: true }),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    remoteId: text("remote_id"),
    remoteUrl: text("remote_url"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    failure: text("failure"),
    failureDetail: text("failure_detail"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    preparedByAgent: boolean("prepared_by_agent").notNull().default(false),
    suggestedByAi: boolean("suggested_by_ai").notNull().default(false),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    askedVersion: integer("asked_version"),
    sentBackBy: text("sent_back_by").references(() => users.id, { onDelete: "set null" }),
    sentBackAt: timestamp("sent_back_at", { withTimezone: true }),
    sentBackReason: text("sent_back_reason"),
    releasedBy: text("released_by").references(() => users.id, { onDelete: "set null" }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedVia: text("released_via").$type<"screen" | "tool" | null>(),
    resolvedBy: text("resolved_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** The same ask sent again finds it, and the model is asked once. */
    requestId: text("request_id"),
    /** What the guard took out of a suggested answer, and why. */
    aiNotes: text("ai_notes").array().notNull().default([]),
  },
  (t) => [
    index("replies_mention_idx").on(t.mentionId, t.createdAt),
    index("replies_waiting_idx").on(t.askedAt).where(sql`state = 'waiting'`),
    index("replies_due_idx").on(t.nextAttemptAt).where(sql`state IN ('queued', 'sending')`),
    uniqueIndex("replies_one_live").on(t.mentionId).where(sql`state IN ('waiting', 'queued', 'sending')`),
    uniqueIndex("replies_request_idx").on(t.createdBy, t.requestId).where(sql`request_id IS NOT NULL`),
  ],
);

export type AiRunState = "asked" | "read" | "failed" | "refused";

export const listeningAiRuns = pgTable(
  "listening_ai_runs",
  {
    id: text("id").primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    mentions: smallint("mentions").notNull(),
    state: text("state").$type<AiRunState>().notNull(),
    costMicro: bigint("cost_micro", { mode: "number" }),
    estimateMicro: bigint("estimate_micro", { mode: "number" }).notNull(),
    model: text("model"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    intents: text("intents").array().notNull().default(sql`'{}'::text[]`),
    watchOrder: text("watch_order").array(),
    mentionOrder: text("mention_order").array(),
    /** Set before each call to the gateway: a run once sent is never refused as if nothing had been asked. */
    attemptedAt: timestamp("attempted_at", { withTimezone: true }),
  },
  (t) => [index("listening_ai_runs_at_idx").on(t.at)],
);

// Nothing reads or fires alert rules now; what they told is only cleared by its age.
export type AlertKind = "spike" | "unhappy" | "rival" | "waiting";
export interface AlertParams {
  multiple?: number;
  window_hours?: number;
  least?: number;
  words?: string[];
  to_inbox?: boolean;
  /** Null: the settings' breach. */
  minutes?: number | null;
}
export interface AlertTell {
  managers?: boolean;
  assignee?: boolean;
  people?: string[];
}

export const alertRules = pgTable("alert_rules", {
  id: text("id").primaryKey(),
  kind: text("kind").$type<AlertKind>().notNull(),
  watchItemIds: text("watch_item_ids").array().notNull().default(sql`'{}'::text[]`),
  params: jsonb("params").$type<AlertParams>().notNull().default({}),
  tell: jsonb("tell").$type<AlertTell>().notNull().default({ managers: true }),
  isOn: boolean("is_on").notNull().default(true),
  leaveOutWho: boolean("leave_out_who").notNull().default(false),
  /** Mentions heard up to here were looked at. */
  checkedThrough: timestamp("checked_through", { withTimezone: true }),
  /** With `checkedThrough`, a keyset in (heard_at, id) order. */
  checkedId: text("checked_id"),
  lastFiredAt: timestamp("last_fired_at", { withTimezone: true }),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const alertFirings = pgTable(
  "alert_firings",
  {
    id: text("id").primaryKey(),
    ruleId: text("rule_id")
      .notNull()
      .references(() => alertRules.id, { onDelete: "cascade" }),
    watchItemId: text("watch_item_id").references(() => watchItems.id, { onDelete: "set null" }),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    windowStart: timestamp("window_start", { withTimezone: true }),
    count: integer("count"),
    usual: numeric("usual", { mode: "number" }),
    mentionIds: text("mention_ids").array().notNull().default(sql`'{}'::text[]`),
    sentence: text("sentence").notNull(),
  },
  (t) => [
    index("alert_firings_at_idx").on(t.at.desc()),
    uniqueIndex("alert_firings_once").on(t.ruleId, sql`coalesce(${t.watchItemId}, '')`, t.windowStart).where(sql`window_start IS NOT NULL`),
  ],
);

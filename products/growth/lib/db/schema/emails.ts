import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import type { EmailDocument } from "@/lib/design/document";
import { users } from "./auth";
import { segments, topics } from "./audience";
import { campaigns } from "./campaigns";
import { forms } from "./forms";
import { templates } from "./design";
import { senders } from "./sending";

/** Mirrors its migrations: change both together. Its columns on `campaign_recipients` are in `./campaigns.ts`. */

export const campaignVersions = pgTable(
  "campaign_versions",
  {
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    version: text("version").notNull().$type<"b" | "c">(),
    document: jsonb("document").$type<EmailDocument>().notNull(),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.campaignId, t.version] })],
);

/** Off until a person who can manage Growth turns it on. */
export const emailArchives = pgTable(
  "email_archives",
  {
    topicId: text("topic_id")
      .primaryKey()
      .references(() => topics.id),
    slug: text("slug").notNull(),
    isOn: boolean("is_on").notNull().default(false),
    searchEngines: boolean("search_engines").notNull().default(false),
    showNew: boolean("show_new").notNull().default(true),
    formId: text("form_id").references(() => forms.id),
    turnedOnAt: timestamp("turned_on_at", { withTimezone: true }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("email_archives_slug_key").on(t.slug)],
);

export type ArchiveEntryState = "shown" | "waiting" | "hidden";
export type ArchiveHiddenWhy = "person" | "words" | "sent_back";

export const archiveEntries = pgTable(
  "archive_entries",
  {
    campaignId: text("campaign_id")
      .primaryKey()
      .references(() => campaigns.id),
    topicId: text("topic_id")
      .notNull()
      .references(() => topics.id),
    slug: text("slug").notNull(),
    state: text("state").notNull().$type<ArchiveEntryState>(),
    hiddenWhy: text("hidden_why").$type<ArchiveHiddenWhy>(),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    sentBackBy: text("sent_back_by").references(() => users.id, { onDelete: "set null" }),
    sentBackAt: timestamp("sent_back_at", { withTimezone: true }),
    sentBackReason: text("sent_back_reason"),
    shownBy: text("shown_by").references(() => users.id, { onDelete: "set null" }),
    shownAt: timestamp("shown_at", { withTimezone: true }),
    hiddenBy: text("hidden_by").references(() => users.id, { onDelete: "set null" }),
    hiddenAt: timestamp("hidden_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("archive_entries_slug_key").on(t.topicId, t.slug),
    index("archive_entries_shown_idx").on(t.topicId, t.shownAt.desc()).where(sql`state = 'shown'`),
    index("archive_entries_waiting_idx").on(t.askedAt).where(sql`state = 'waiting'`),
  ],
);

export type FeedSource = "blog" | "address";
export type FeedMode = "each" | "digest";
export type FeedState = "on" | "paused" | "failing";
/** `short`: its title, link and 300 characters. */
export type FeedItemContent = "full" | "short";
export type FeedItemState = "before" | "waiting" | "drafted" | "unusable";
export type FeedItemUnusable = "not_https" | "rights" | "not_live";

export const emailFeeds = pgTable(
  "email_feeds",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    source: text("source").notNull().$type<FeedSource>(),
    url: text("url"),
    feedTitle: text("feed_title").notNull().default(""),
    mode: text("mode").notNull().$type<FeedMode>(),
    every: text("every").$type<"day" | "week">(),
    weekday: smallint("weekday"),
    hour: smallint("hour"),
    timeZone: text("time_zone"),
    itemContent: text("item_content").notNull().default("full").$type<FeedItemContent>(),
    templateId: text("template_id").references(() => templates.id, { onDelete: "set null" }),
    topicId: text("topic_id")
      .notNull()
      .references(() => topics.id),
    audience: text("audience").notNull().default("topic").$type<"topic" | "segment">(),
    segmentId: text("segment_id").references(() => segments.id),
    senderId: text("sender_id").references(() => senders.id),
    subject: text("subject").notNull().default(""),
    intro: text("intro").notNull().default(""),
    maxItems: smallint("max_items").notNull().default(6),
    state: text("state").notNull().default("on").$type<FeedState>(),
    stateDetail: text("state_detail"),
    failsInRow: integer("fails_in_row").notNull().default(0),
    /** The feed's rights words while they forbid reuse: nothing of it becomes a draft. */
    rightsForbid: text("rights_forbid"),
    etag: text("etag"),
    lastModified: text("last_modified"),
    blogAfter: jsonb("blog_after").$type<{ at: string; id: string } | null>(),
    lastReadAt: timestamp("last_read_at", { withTimezone: true }),
    nextReadAt: timestamp("next_read_at", { withTimezone: true }).notNull().defaultNow(),
    nextDigestAt: timestamp("next_digest_at", { withTimezone: true }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    index("email_feeds_due_idx").on(t.nextReadAt).where(sql`archived_at IS NULL AND state <> 'paused'`),
    index("email_feeds_digest_idx").on(t.nextDigestAt).where(sql`archived_at IS NULL AND state <> 'paused' AND mode = 'digest'`),
  ],
);

export const emailFeedItems = pgTable(
  "email_feed_items",
  {
    feedId: text("feed_id")
      .notNull()
      .references(() => emailFeeds.id, { onDelete: "cascade" }),
    itemKey: text("item_key").notNull(),
    title: text("title").notNull(),
    link: text("link").notNull(),
    summary: text("summary").notNull().default(""),
    content: text("content"),
    image: text("image"),
    imageAlt: text("image_alt"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
    state: text("state").notNull().$type<FeedItemState>(),
    unusableWhy: text("unusable_why").$type<FeedItemUnusable>(),
    campaignId: text("campaign_id").references(() => campaigns.id),
  },
  (t) => [primaryKey({ columns: [t.feedId, t.itemKey] }), index("email_feed_items_waiting_idx").on(t.feedId, t.seenAt).where(sql`state = 'waiting'`)],
);

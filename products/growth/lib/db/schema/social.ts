import { sql } from "drizzle-orm";
import { type AnyPgColumn, bigint, boolean, date, index, integer, jsonb, numeric, pgTable, primaryKey, smallint, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { images } from "./design";

// Mirrors the social migrations: change both together.

// Plain text with no check, so a new network needs no column change.
export type SocialNetworkId = "bluesky" | "mastodon" | "linkedin" | "facebook" | "instagram" | "threads" | "x" | "tiktok" | "youtube" | "pinterest" | "google_business" | "reddit" | "telegram" | "discord" | "slack" | "other";
export type SocialClientNetwork = "linkedin" | "meta" | "mastodon" | "service";
export type SocialClientState = "unchecked" | "works" | "refused";
export type SocialAccountKind = "profile" | "page";
/** `manual`: an account posted to only by hand, on a network no route reaches. */
export type SocialRoute = "direct" | "service" | "fake" | "manual";
export type SocialAccountState = "connected" | "broken" | "disconnected";

/** Removed, once, at every service they had one when they leave. */
export const socialPersonPlaces = pgTable(
  "social_person_places",
  {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    service: text("service").notNull(),
    placeKey: text("place_key").notNull(),
    madeAt: timestamp("made_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removal: text("removal").$type<"removed" | "none" | "by_hand">(),
    /** The places go on a check at least seven days after the person was first found gone. */
    goneSeenAt: timestamp("gone_seen_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.service] })],
);

export const socialClients = pgTable(
  "social_clients",
  {
    id: text("id").primaryKey(),
    network: text("network").$type<SocialClientNetwork>().notNull(),
    scope: text("scope").notNull(),
    madeBy: text("made_by").$type<"person" | "growth">().notNull(),
    clientId: text("client_id").notNull(),
    secretBox: text("secret_box"),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    state: text("state").$type<SocialClientState>().notNull().default("unchecked"),
    stateDetail: text("state_detail"),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    setBy: text("set_by").references(() => users.id, { onDelete: "set null" }),
    setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("social_clients_network_scope_key").on(t.network, t.scope)],
);

export const socialAccounts = pgTable(
  "social_accounts",
  {
    id: text("id").primaryKey(),
    network: text("network").$type<SocialNetworkId>().notNull(),
    kind: text("kind").$type<SocialAccountKind>().notNull(),
    route: text("route").$type<SocialRoute>().notNull().default("direct"),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "cascade" }),
    remoteId: text("remote_id").notNull(),
    handle: text("handle").notNull(),
    displayName: text("display_name").notNull().default(""),
    profileUrl: text("profile_url"),
    server: text("server"),
    limits: jsonb("limits").$type<Record<string, unknown>>().notNull().default({}),
    credentialBox: text("credential_box"),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    state: text("state").$type<SocialAccountState>().notNull().default("connected"),
    brokenReason: text("broken_reason"),
    brokenDetail: text("broken_detail"),
    brokenAt: timestamp("broken_at", { withTimezone: true }),
    warnedAt: timestamp("warned_at", { withTimezone: true }),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
    checkFailures: integer("check_failures").notNull().default(0),
    clientId: text("client_id").references(() => socialClients.id, { onDelete: "set null" }),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    connectedBy: text("connected_by").references(() => users.id, { onDelete: "set null" }),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
    disconnectedBy: text("disconnected_by").references(() => users.id, { onDelete: "set null" }),
    disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("social_accounts_live_key").on(t.network, t.remoteId, sql`coalesce(${t.ownerId}, '')`).where(sql`state <> 'disconnected'`),
    index("social_accounts_owner_idx").on(t.ownerId).where(sql`state <> 'disconnected'`),
  ],
);

/** No figures is a gap, never 0. */
export const socialAccountDays = pgTable(
  "social_account_days",
  {
    accountId: text("account_id").notNull().references(() => socialAccounts.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    followers: integer("followers"),
    following: integer("following"),
    posts: integer("posts"),
    note: text("note"),
    readAt: timestamp("read_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.day] })],
);

export type PostState = "draft" | "waiting" | "scheduled" | "publishing" | "published" | "partly_published" | "failed";
/** `by_hand`: due to be posted by a person, until they mark it posted. */
export type TargetState = "queued" | "publishing" | "published" | "failed" | "unknown" | "skipped" | "by_hand";
export interface PostLink {
  url: string;
  title: string;
  description: string;
  /** An object key (`cards/<hex>.jpg`), or null. */
  card_image: string | null;
  fetched_at: string | null;
  fetch: "ok" | "failed";
  /** `to` is the full address it goes to. */
  short?: { id: string; code: string; to: string } | null;
}
export type SocialPostMadeFrom =
  | { kind: "import"; import: string; key: string; row: number }
  | { kind: "feed"; feed: string; key: string; title: string }
  | { kind: "blog_post"; key: string; title?: string }
  /** `key` is that post too, so there is one follow-up. */
  | { kind: "follow_up"; key: string; post: string };

export interface PostMedia {
  image_id: string;
  alt: string;
}

/** The first part is the post's own words and pictures. */
export interface PostPart {
  text: string;
  media: PostMedia[];
}

/** Its cover and alt text are the video's own, in the library. */
export interface PostVideo {
  video_id: string;
}

export interface PostDocument {
  document_id: string;
}

/** Each only where the network has more than one way. */
export interface NetworkOptions {
  /** LinkedIn needs a title for a PDF. */
  linkedin?: { document_title?: string };
  instagram?: { as?: "reel" | "story"; in_feed?: boolean };
  facebook?: { as?: "post" | "reel" | "story" };
  youtube?: { privacy?: "public" | "unlisted" | "private" };
  tiktok?: { privacy?: "everyone" | "friends" | "followers" | "only_me" };
  /** Unset or `everyone`: anyone. */
  x?: { replies?: "everyone" | "following" | "mentioned" | "subscribers" | "verified" };
}

/** Kept whole in Library's store, never changed. */
export const socialDocuments = pgTable("social_documents", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  bytes: integer("bytes").notNull(),
  pages: integer("pages").notNull(),
  sha256: text("sha256").notNull(),
  objectKey: text("object_key").notNull(),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const videos = pgTable(
  "videos",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull().default(""),
    // 'checking' while it is read for what it is, 'removing' until its parts are gone from the store.
    state: text("state").$type<"uploading" | "checking" | "ready" | "removing">().notNull().default("uploading"),
    bytes: bigint("bytes", { mode: "number" }).notNull(),
    partBytes: integer("part_bytes").notNull(),
    parts: integer("parts").notNull(),
    received: integer("received").array().notNull().default(sql`'{}'::integer[]`),
    // Each part's object by its number, and the objects written that are not (or no longer) a part.
    partKeys: text("part_keys").array().notNull().default(sql`'{}'::text[]`),
    strayKeys: text("stray_keys").array().notNull().default(sql`'{}'::text[]`),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    width: integer("width"),
    height: integer("height"),
    frameRate: numeric("frame_rate", { precision: 7, scale: 3, mode: "number" }),
    videoCodec: text("video_codec"),
    audioCodec: text("audio_codec"),
    faststart: boolean("faststart"),
    coverImageId: text("cover_image_id").references(() => images.id, { onDelete: "set null" }),
    coverAtMs: integer("cover_at_ms"),
    alt: text("alt").notNull().default(""),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("videos_created_idx").on(t.createdAt.desc(), t.id.desc()).where(sql`state = 'ready'`), index("videos_open_idx").on(t.expiresAt).where(sql`state <> 'ready'`)],
);

export const postSeries = pgTable(
  "post_series",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /** Monday 1 to Sunday 7, or null. */
    weekday: smallint("weekday"),
    about: text("about").notNull().default(""),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("post_series_name_idx").on(sql`lower(${t.name})`)],
);

export const posts = pgTable(
  "posts",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull().default(""),
    // Growth made the name: the search never reads it.
    nameMade: boolean("name_made").notNull().default(false),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "cascade" }),
    text: text("text").notNull().default(""),
    versions: jsonb("versions").$type<Partial<Record<SocialNetworkId, { text: string }>>>().notNull().default({}),
    link: jsonb("link").$type<PostLink | null>(),
    media: jsonb("media").$type<PostMedia[]>().notNull().default([]),
    thread: jsonb("thread").$type<PostPart[]>().notNull().default([]),
    accountIds: text("account_ids").array().notNull().default(sql`'{}'::text[]`),
    publishAt: timestamp("publish_at", { withTimezone: true }),
    state: text("state").$type<PostState>().notNull().default("draft"),
    version: integer("version").notNull().default(1),
    frozen: jsonb("frozen").$type<Record<string, unknown> | null>(),
    frozenVersion: integer("frozen_version"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    preparedByAgent: boolean("prepared_by_agent").notNull().default(false),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askedFor: timestamp("asked_for", { withTimezone: true }),
    askNote: text("ask_note"),
    askedVersion: integer("asked_version"),
    askedFrom: text("asked_from").$type<PostState | null>(),
    sentBackBy: text("sent_back_by").references(() => users.id, { onDelete: "set null" }),
    sentBackAt: timestamp("sent_back_at", { withTimezone: true }),
    sentBackReason: text("sent_back_reason"),
    releasedBy: text("released_by").references(() => users.id, { onDelete: "set null" }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedVia: text("released_via").$type<"screen" | "tool" | null>(),
    releasedByAgent: boolean("released_by_agent").notNull().default(false),
    approvedBy: text("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    figuresAskedAt: timestamp("figures_asked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    seriesId: text("series_id").references(() => postSeries.id, { onDelete: "set null" }),
    inQueue: boolean("in_queue").notNull().default(false),
    /** Where it came from (0395): an import's row, a feed's entry, a blog post; null when written in Growth. */
    madeFrom: jsonb("made_from").$type<SocialPostMadeFrom | null>(),
    /** Its set of dated repeats and its place in it (0394), or null. */
    repeatId: text("repeat_id").references((): AnyPgColumn => postRepeats.id, { onDelete: "set null" }),
    repeatIndex: smallint("repeat_index"),
    /** One text and a version per network, or null. */
    firstComment: jsonb("first_comment").$type<{ text: string; versions?: Partial<Record<SocialNetworkId, { text: string }>> } | null>(),
    /** The accounts this post leaves the signature off. */
    signatureOff: text("signature_off").array().notNull().default(sql`'{}'::text[]`),
    /** Empty: none. */
    title: text("title").notNull().default(""),
    /** The accounts it goes to by hand although Growth could post to them. */
    byHand: text("by_hand").array().notNull().default(sql`'{}'::text[]`),
    /** A post carries pictures or one video, never both. */
    video: jsonb("video").$type<PostVideo | null>(),
    networkOptions: jsonb("network_options").$type<NetworkOptions>().notNull().default({}),
    /** A post carries pictures, one video or one PDF, never a mix. */
    document: jsonb("document").$type<PostDocument | null>(),
  },
  (t) => [
    index("posts_series_idx").on(t.seriesId).where(sql`series_id IS NOT NULL`),
    index("posts_list_idx").on(t.updatedAt.desc(), t.id.desc()),
    index("posts_calendar_idx").on(t.publishAt).where(sql`publish_at IS NOT NULL`),
    index("posts_due_idx").on(t.publishAt).where(sql`state = 'scheduled'`),
    index("posts_waiting_idx").on(t.askedAt).where(sql`state = 'waiting'`),
    index("posts_queue_idx").on(t.publishAt).where(sql`in_queue AND state IN ('scheduled', 'waiting')`),
    index("posts_document_idx").on(sql`(${t.document}->>'document_id')`).where(sql`document IS NOT NULL`),
    index("posts_video_idx").on(sql`(${t.video}->>'video_id')`).where(sql`video IS NOT NULL`),
  ],
);

export const postTargets = pgTable(
  "post_targets",
  {
    postId: text("post_id").notNull().references(() => posts.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull().references(() => socialAccounts.id),
    position: smallint("position").notNull(),
    network: text("network").$type<SocialNetworkId>().notNull(),
    route: text("route").$type<SocialRoute | null>(),
    /** The posting service its first send went through: another one never sends it again. */
    service: text("service"),
    state: text("state").$type<TargetState>().notNull().default("queued"),
    key: text("key").notNull(),
    stage: jsonb("stage").$type<Record<string, unknown>>().notNull().default({}),
    attempts: smallint("attempts").notNull().default(0),
    firstAttemptAt: timestamp("first_attempt_at", { withTimezone: true }),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    inDoubt: boolean("in_doubt").notNull().default(false),
    remoteId: text("remote_id"),
    remoteUrl: text("remote_url"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    failure: text("failure"),
    failureDetail: text("failure_detail"),
    resolvedBy: text("resolved_by").references(() => users.id, { onDelete: "set null" }),
    figures: jsonb("figures").$type<Record<string, number> | null>(),
    figuresReadAt: timestamp("figures_read_at", { withTimezone: true }),
    figuresNextAt: timestamp("figures_next_at", { withTimezone: true }),
    figuresError: text("figures_error"),
    figuresErrorAt: timestamp("figures_error_at", { withTimezone: true }),
    /** At each age they are read at: what a post is compared by. */
    figuresByAge: jsonb("figures_by_age").$type<Partial<Record<StandoutAge, Record<string, number>>>>().notNull().default({}),
    markedBy: text("marked_by").references(() => users.id, { onDelete: "set null" }),
    markedAt: timestamp("marked_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.accountId] }),
    index("post_targets_due_idx").on(t.nextAttemptAt).where(sql`state IN ('queued', 'publishing')`),
    index("post_targets_account_published_idx").on(t.accountId, t.publishedAt).where(sql`state = 'published'`),
    index("post_targets_figures_idx").on(t.figuresNextAt).where(sql`state = 'published'`),
  ],
);

export type StandoutAge = "1h" | "1d" | "7d" | "30d";

export const postStandouts = pgTable(
  "post_standouts",
  {
    postId: text("post_id").notNull().references(() => posts.id, { onDelete: "cascade" }),
    network: text("network").$type<SocialNetworkId>().notNull(),
    accountId: text("account_id").notNull().references(() => socialAccounts.id),
    age: text("age").$type<StandoutAge>().notNull(),
    figure: text("figure").notNull(),
    value: bigint("value", { mode: "number" }).notNull(),
    usual: numeric("usual", { precision: 14, scale: 2, mode: "number" }).notNull(),
    earlier: integer("earlier").notNull(),
    toldAt: timestamp("told_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.postId, t.network] })],
);

export const socialSettings = pgTable("social_settings", {
  id: text("id").primaryKey().default("default"),
  standoutTimes: numeric("standout_times", { precision: 4, scale: 1, mode: "number" }).notNull().default(2),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const socialRenditions = pgTable(
  "social_renditions",
  {
    name: text("name").primaryKey(),
    postId: text("post_id").notNull().references(() => posts.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull().references(() => socialAccounts.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("social_renditions_created_idx").on(t.createdAt)],
);

export const postAttempts = pgTable(
  "post_attempts",
  {
    postId: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    accountId: text("account_id")
      .notNull()
      .references(() => socialAccounts.id),
    network: text("network").$type<SocialNetworkId>().notNull(),
    state: text("state").$type<TargetState>().notNull(),
    failure: text("failure"),
    failureDetail: text("failure_detail"),
    attempts: smallint("attempts").notNull().default(0),
    firstAttemptAt: timestamp("first_attempt_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }).notNull().defaultNow(),
    closedBy: text("closed_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [primaryKey({ columns: [t.postId, t.accountId, t.closedAt] })],
);

/** Monday 1 to Sunday 7, and minutes after midnight, on the schedule's clock. */
export interface PostingTime {
  d: number;
  m: number;
}

export const postingSchedules = pgTable("posting_schedules", {
  accountId: text("account_id")
    .primaryKey()
    .references(() => socialAccounts.id, { onDelete: "cascade" }),
  zone: text("zone").notNull(),
  times: jsonb("times").$type<PostingTime[]>().notNull().default([]),
  setBy: text("set_by").references(() => users.id, { onDelete: "set null" }),
  setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
});

export type SnippetKind = "caption" | "hashtags" | "signature";

export const postSnippets = pgTable(
  "post_snippets",
  {
    id: text("id").primaryKey(),
    kind: text("kind").$type<SnippetKind>().notNull(),
    name: text("name").notNull().default(""),
    words: text("words").notNull(),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "cascade" }),
    accountId: text("account_id").references(() => socialAccounts.id, { onDelete: "cascade" }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("post_snippets_signature_key").on(t.accountId).where(sql`kind = 'signature'`)],
);

export type PostNoteKind = "note" | "ask" | "sent_back" | "outside";
export type PostShareState = "waiting" | "live" | "revoked";

/** The post as a person approved it. */
export interface SharedPost {
  publishAt: string | null;
  /** So a later change to the post is noticed. */
  print: string;
  accounts: Array<{
    id: string;
    network: SocialNetworkId;
    networkLabel: string;
    handle: string;
    displayName: string;
    company: boolean;
    practice: boolean;
    rendition: import("@/lib/social/networks/types").Rendition;
  }>;
  /** By image id. */
  pictures: Record<string, string>;
}

export const postShareLinks = pgTable(
  "post_share_links",
  {
    id: text("id").primaryKey(),
    postId: text("post_id")
      .notNull()
      .references((): AnyPgColumn => posts.id, { onDelete: "cascade" }),
    state: text("state").$type<PostShareState>().notNull(),
    tokenDigest: text("token_digest").unique(),
    days: integer("days").notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    shown: jsonb("shown").$type<SharedPost | null>(),
    note: text("note").notNull().default(""),
    byAgent: boolean("by_agent").notNull().default(false),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    releasedBy: text("released_by").references(() => users.id, { onDelete: "set null" }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    revokedBy: text("revoked_by").references(() => users.id, { onDelete: "set null" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    reason: text("reason"),
  },
  (t) => [index("post_share_links_post_idx").on(t.postId, t.createdAt)],
);

/** Never published. */
export const postNotes = pgTable(
  "post_notes",
  {
    id: text("id").primaryKey(),
    postId: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    kind: text("kind").$type<PostNoteKind>().notNull().default("note"),
    authorId: text("author_id").references(() => users.id, { onDelete: "set null" }),
    byAgent: boolean("by_agent").notNull().default(false),
    words: text("words").notNull(),
    mentions: text("mentions").array().notNull().default(sql`'{}'::text[]`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    /** The name an outside comment's writer gave. */
    outsideName: text("outside_name"),
    shareLinkId: text("share_link_id").references(() => postShareLinks.id, { onDelete: "set null" }),
    aboutPrint: text("about_print"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: text("resolved_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("post_notes_post_idx").on(t.postId, t.createdAt)],
);

export type FirstCommentState = "after_post" | "queued" | "sending" | "sent" | "failed" | "unknown" | "not_sent" | "with_post";

/** Sent once its target is published, exactly once. */
export const firstComments = pgTable(
  "first_comments",
  {
    postId: text("post_id").notNull(),
    accountId: text("account_id").notNull(),
    state: text("state").$type<FirstCommentState>().notNull().default("after_post"),
    key: text("key").notNull(),
    stage: jsonb("stage").$type<Record<string, unknown>>().notNull().default({}),
    attempts: smallint("attempts").notNull().default(0),
    firstAttemptAt: timestamp("first_attempt_at", { withTimezone: true }),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    inDoubt: boolean("in_doubt").notNull().default(false),
    remoteId: text("remote_id"),
    remoteUrl: text("remote_url"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    failure: text("failure"),
    failureDetail: text("failure_detail"),
  },
  (t) => [primaryKey({ columns: [t.postId, t.accountId] }), index("first_comments_due_idx").on(t.nextAttemptAt).where(sql`state IN ('queued', 'sending')`)],
);

export type RepeatEvery = "week" | "2_weeks" | "4_weeks" | "month" | "series";

/** Approved at set-up, each copy a post of its own. */
export const postRepeats = pgTable("post_repeats", {
  id: text("id").primaryKey(),
  every: text("every").$type<RepeatEvery>().notNull(),
  times: smallint("times").notNull(),
  madeBy: text("made_by").references(() => users.id, { onDelete: "set null" }),
  madeAt: timestamp("made_at", { withTimezone: true }).notNull().defaultNow(),
  stoppedBy: text("stopped_by").references(() => users.id, { onDelete: "set null" }),
  stoppedAt: timestamp("stopped_at", { withTimezone: true }),
});

export type PostImportState = "read" | "making" | "made" | "failed";

/** Kept 7 days unread, 90 once made. */
export const postImports = pgTable("post_imports", {
  id: text("id").primaryKey(),
  fileName: text("file_name").notNull(),
  ownerId: text("owner_id").references(() => users.id, { onDelete: "cascade" }),
  accountIds: text("account_ids").array().notNull(),
  zone: text("zone").notNull(),
  planUntimed: boolean("plan_untimed").notNull().default(false),
  rows: jsonb("rows").$type<unknown[]>().notNull(),
  columns: jsonb("columns").$type<Record<string, unknown>>().notNull().default({}),
  state: text("state").$type<PostImportState>().notNull().default("read"),
  made: integer("made").notNull().default(0),
  readBy: text("read_by").references(() => users.id, { onDelete: "set null" }),
  madeBy: text("made_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  madeAt: timestamp("made_at", { withTimezone: true }),
});

export const postFeeds = pgTable(
  "post_feeds",
  {
    id: text("id").primaryKey(),
    kind: text("kind").$type<"blog" | "feed">().notNull(),
    feedId: text("feed_id").unique(),
    isOn: boolean("is_on").notNull().default(false),
    accountIds: text("account_ids").array().notNull().default(sql`'{}'::text[]`),
    wordsBefore: text("words_before").notNull().default(""),
    perDay: smallint("per_day").notNull().default(3),
    plan: boolean("plan").notNull().default(true),
    shortOnly: boolean("short_only").notNull().default(false),
    seenSince: timestamp("seen_since", { withTimezone: true }),
    lastMadeAt: timestamp("last_made_at", { withTimezone: true }),
    made: integer("made").notNull().default(0),
    lastNote: text("last_note"),
    setBy: text("set_by").references(() => users.id, { onDelete: "set null" }),
    setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
    etag: text("etag"),
    lastModified: text("last_modified"),
    readAt: timestamp("read_at", { withTimezone: true }),
    // The entries a read left for want of the day's room, as their drafts' jobs would carry them.
    waiting: jsonb("waiting").$type<Array<{ key: string; title: string; link: string; summary: string; content: string; pictures: string[]; published?: string }>>().notNull().default([]),
    // When an undated entry was first seen, by its key.
    firstSeen: jsonb("first_seen").$type<Record<string, string>>().notNull().default({}),
  },
  (t) => [uniqueIndex("post_feeds_blog_key").on(t.kind).where(sql`${t.kind} = 'blog'`)],
);
export type PostFeedRow = typeof postFeeds.$inferSelect;

/** No time, series or release. */
export interface PostTemplateContent {
  text: string;
  title: string;
  versions: Partial<Record<SocialNetworkId, { text: string }>>;
  firstComment: { text: string; versions?: Partial<Record<SocialNetworkId, { text: string }>> } | null;
  networkOptions: NetworkOptions;
  link: PostLink | null;
  media: PostMedia[];
  thread: PostPart[];
  video: PostVideo | null;
  document: PostDocument | null;
  byHand: string[];
  signatureOff: string[];
}

export const postTemplates = pgTable(
  "post_templates",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "cascade" }),
    voice: text("voice").$type<"company" | "me">().notNull().default("company"),
    accountIds: text("account_ids").array().notNull().default(sql`'{}'::text[]`),
    content: jsonb("content").$type<PostTemplateContent>().notNull(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("post_templates_name_key").on(sql`coalesce(${t.ownerId}, '')`, sql`lower(${t.name})`)],
);

/** Never part of what goes out. */
export const postTags = pgTable(
  "post_tags",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    colour: text("colour").notNull(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("post_tags_name_key").on(sql`lower(${t.name})`)],
);

export const postTagLinks = pgTable(
  "post_tag_links",
  {
    postId: text("post_id").notNull().references(() => posts.id, { onDelete: "cascade" }),
    tagId: text("tag_id").notNull().references(() => postTags.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.postId, t.tagId] }), index("post_tag_links_tag_idx").on(t.tagId)],
);

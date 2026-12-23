import { sql } from "drizzle-orm";
import { bigint, boolean, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { EmailDocument } from "@/lib/design/document";
import type { PageDocument } from "@/lib/pages/document";
import type { PostDocument } from "@/lib/blog/document";
import type { PictureShape } from "@/lib/studio/words";
import { users } from "./auth";
import type { SocialNetworkId } from "./social";

// Mirrors the studio's migrations: change both together.

export interface VoiceExample {
  label: string;
  text: string;
}

export const brandVoiceVersions = pgTable("brand_voice_versions", {
  version: integer("version").primaryKey(),
  tone: text("tone").notNull().default(""),
  useWords: text("use_words").array().notNull().default([]),
  avoidWords: text("avoid_words").array().notNull().default([]),
  signOff: text("sign_off").notNull().default(""),
  examples: jsonb("examples").$type<VoiceExample[]>().notNull().default([]),
  /** The only hashtags a post draft may carry besides its brief's and its series'. */
  hashtags: text("hashtags").array().notNull().default([]),
  createdBy: text("created_by")
    .notNull()
    .references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const studioSettings = pgTable("studio_settings", {
  id: text("id").primaryKey().default("default"),
  readCalls: boolean("read_calls").notNull().default(true),
  readMeetings: boolean("read_meetings").notNull().default(true),
  readPages: boolean("read_pages").notNull().default(true),
  /** Null until a manager picks it. */
  releaseTemplateId: text("release_template_id"),
  releaseRole: text("release_role"),
  releaseWordsField: text("release_words_field"),
  releaseNameField: text("release_name_field"),
  /** Locked. */
  releaseWithdrawField: text("release_withdraw_field"),
  /** Whether a picture made with AI says so at the end of its description. */
  sayAiPictures: boolean("say_ai_pictures").notNull().default(true),
  /** Their own agreement (their link or a signed release), not a person's tick. */
  quotesNeedRelease: boolean("quotes_need_release").notNull().default(false),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type StudioDraftState = "ready" | "used" | "discarded";
export type StudioDraftVia = "screen" | "tool" | "routine";
export type StudioDraftKind = "email" | "post" | "page" | "blog_post";
export type RoutineMakes = Exclude<StudioDraftKind, "blog_post">;
export type StudioStartFrom = { kind: "campaign"; id: string } | { kind: "template"; id: string };
export type StudioUsedAs = StudioStartFrom | { kind: "post"; id: string } | { kind: "page"; id: string } | { kind: "journey_email"; id: string; step_id: string } | { kind: "blog_post"; id: string };
export type StudioDraftTarget =
  | { place: "campaign" }
  | { place: "journey_email"; journey_id: string; step_id: string }
  | { place: "post"; post_id?: string }
  | { place: "series_gap"; series_id: string; day: string; at: string; zone?: string }
  | { place: "page"; page_id?: string }
  | { place: "page_block"; page_id: string; block_id: string; block_type: string }
  | { place: "blog_post" }
  | { place: "translation" };
export interface TranslatedFrom {
  kind: "page" | "blog_post" | "campaign";
  id: string;
  language: string;
}
export type StudioPlace = StudioDraftTarget["place"];
export interface PictureIdea {
  description: string;
  shape: PictureShape;
}
/** Each text read by social's own readers before it is stored. */
export interface StudioPostContent {
  text: string;
  versions: Partial<Record<SocialNetworkId, string>>;
  link: string | null;
  accounts: string[];
  networks: SocialNetworkId[];
  picture_idea: PictureIdea | null;
}
/** Read by `checkPage` before it is stored, picture ideas beside it, never in it. */
export interface StudioPageContent {
  document: PageDocument;
  picture_ideas: Array<PictureIdea & { block_id: string }>;
  form_id: string | null;
}
/**
 * Read by the blog's `checkPost` before it is stored, picture ideas beside it, never in it (`block_id` names a
 * picture block, or `cover`).
 */
export interface StudioBlogPostContent {
  document: PostDocument;
  picture_ideas: Array<PictureIdea & { block_id: string }>;
}
/** Its id and title, never its text. */
export interface DraftSource {
  id: string;
  title: string;
  at: string | null;
}
/** Ids, titles, times and addresses, never text. */
export interface DraftRead {
  material_id: string;
  kind: "call" | "meeting" | "page" | "mention";
  title: string;
  at: string;
  url: string;
}
export interface DraftLeftOut {
  material_id?: string;
  title?: string;
  why: string;
}
export interface DraftUsageRecord {
  model: string;
  tier: string;
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
  cost_micro_usd?: number;
}

export const studioDrafts = pgTable(
  "studio_drafts",
  {
    id: text("id").primaryKey(),
    kind: text("kind").$type<StudioDraftKind>().notNull().default("email"),
    name: text("name").notNull(),
    madeFor: text("made_for")
      .notNull()
      .references(() => users.id),
    madeBy: text("made_by").references(() => users.id, { onDelete: "set null" }),
    madeVia: text("made_via").$type<StudioDraftVia>().notNull(),
    routineId: text("routine_id").references((): AnyPgColumn => studioRoutines.id, { onDelete: "set null" }),
    how: text("how").$type<"ai" | "quotes">().notNull(),
    brief: text("brief").notNull().default(""),
    startFrom: jsonb("start_from").$type<StudioStartFrom | null>(),
    /** Null for a post or a page. */
    document: jsonb("document").$type<EmailDocument>(),
    post: jsonb("post").$type<StudioPostContent>(),
    page: jsonb("page").$type<StudioPageContent>(),
    blogPost: jsonb("blog_post").$type<StudioBlogPostContent>(),
    target: jsonb("target").$type<StudioDraftTarget>().notNull().default({ place: "campaign" }),
    sources: jsonb("sources").$type<DraftSource[]>().notNull().default([]),
    testimonialIds: text("testimonial_ids").array().notNull().default([]),
    subjects: jsonb("subjects").$type<Array<{ subject: string; preview: string }>>().notNull().default([]),
    explanation: text("explanation").notNull().default(""),
    notes: jsonb("notes").$type<string[]>().notNull().default([]),
    read: jsonb("read").$type<DraftRead[]>().notNull().default([]),
    leftOut: jsonb("left_out").$type<DraftLeftOut[]>().notNull().default([]),
    voiceVersion: integer("voice_version"),
    usage: jsonb("usage").$type<DraftUsageRecord | null>(),
    materialIds: text("material_ids").array().notNull().default([]),
    state: text("state").$type<StudioDraftState>().notNull().default("ready"),
    usedAs: jsonb("used_as").$type<StudioUsedAs | null>(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    discardedAt: timestamp("discarded_at", { withTimezone: true }),
    /** The same ask sent again finds this draft. */
    requestId: text("request_id"),
    /** Null for every draft but a translation. */
    language: text("language"),
    /** Set exactly when `language` is. */
    translatedFrom: jsonb("translated_from").$type<TranslatedFrom | null>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("studio_drafts_made_for_idx").on(t.madeFor, t.state, t.createdAt.desc()),
    index("studio_drafts_routine_idx").on(t.routineId, t.createdAt.desc()).where(sql`routine_id IS NOT NULL`),
    uniqueIndex("studio_drafts_request_idx").on(t.madeFor, t.requestId).where(sql`request_id IS NOT NULL`),
    index("studio_drafts_kind_idx").on(t.madeFor, t.state, t.kind, t.createdAt.desc()),
    index("studio_drafts_gap_idx").on(sql`(${t.target}->>'series_id')`, sql`(${t.target}->>'day')`).where(sql`target->>'place' = 'series_gap' AND state = 'ready'`),
    index("studio_drafts_testimonials_idx").using("gin", t.testimonialIds).where(sql`state = 'ready'`),
  ],
);

export type RoutineSchedule = { kind: "monthly"; day: number; time: string } | { kind: "weekly"; weekday: number; time: string } | { kind: "after_meeting"; title_has: string; daily_cap: number };
export interface RoutineMaterial {
  calls: boolean;
  meetings: boolean;
  pages: string[];
}
export type RoutineStart = { kind: "template"; id: string } | { kind: "last_campaign"; topic_id: string };
export type RunOutcome = "drafted" | "nothing_new" | "skipped" | "off" | "limit" | "failed";
export type RunReason = "owner_gone" | "switched_off" | "nothing_new" | "series_full" | "no_accounts" | (string & {});
/** Where a routine's drafts go (migration 0149): a post's accounts or a series to fill; a page's form; null for an email. */
export type RoutinePlace = { account_ids: string[] } | { series_id: string } | { form_id: string | null } | null;

export const studioRoutines = pgTable(
  "studio_routines",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    brief: text("brief").notNull(),
    schedule: jsonb("schedule").$type<RoutineSchedule>().notNull(),
    timeZone: text("time_zone").notNull(),
    material: jsonb("material").$type<RoutineMaterial>().notNull().default({ calls: false, meetings: false, pages: [] }),
    startFrom: jsonb("start_from").$type<RoutineStart | null>(),
    makes: text("makes").$type<RoutineMakes>().notNull().default("email"),
    place: jsonb("place").$type<RoutinePlace>(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id),
    on: boolean("on").notNull().default(true),
    pausedReason: text("paused_reason").$type<"owner_gone" | null>(),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    failingSince: timestamp("failing_since", { withTimezone: true }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (t) => [index("studio_routines_due_idx").on(t.on, t.nextRunAt).where(sql`removed_at IS NULL`)],
);

export const studioRuns = pgTable(
  "studio_runs",
  {
    id: text("id").primaryKey(),
    routineId: text("routine_id")
      .notNull()
      .references(() => studioRoutines.id, { onDelete: "cascade" }),
    trigger: text("trigger").$type<"schedule" | "meeting" | "person">().notNull(),
    slot: text("slot").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    outcome: text("outcome").$type<RunOutcome | null>(),
    reason: text("reason"),
    draftId: text("draft_id").references(() => studioDrafts.id, { onDelete: "set null" }),
    usage: jsonb("usage").$type<DraftUsageRecord | null>(),
  },
  (t) => [unique("studio_runs_slot_key").on(t.routineId, t.slot), index("studio_runs_routine_idx").on(t.routineId, t.startedAt.desc())],
);

/** What the caps count; an ask sent again counts once. */
export const studioAiCalls = pgTable(
  "studio_ai_calls",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    personId: text("person_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** `translate` is under the drafts' own caps. */
    kind: text("kind").$type<"draft" | "subjects" | "picture" | "helper" | "reply" | "summary" | "outreach_line" | "reply_sort" | "translate">().notNull(),
    requestId: text("request_id"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("studio_ai_calls_person_idx").on(t.personId, t.kind, t.at.desc()),
    uniqueIndex("studio_ai_calls_request_idx").on(t.personId, t.kind, t.requestId).where(sql`request_id IS NOT NULL`),
  ],
);

export interface ReleaseInstantiateBody {
  title?: string;
  bindings: Array<{ roleName: string; name: string; email: string }>;
  prefill?: Record<string, { value: string; readOnly?: boolean }>;
  source?: { app: "growth"; kind: "testimonial"; id: string };
}

export type ReleaseState = "sending" | "sent" | "signed" | "declined" | "voided" | "expired" | "stale" | "withdrawn" | "failed" | "practice";

/**
 * `text`, `shownAs`, `detail` and `attributionKey` are exactly what the document was sent with: the release agrees to
 * those or to nothing. Written before Corsac is asked (`sending`), so a document out for signature is never
 * untracked. No foreign key on `testimonialId`: testimonials are made by a later migration.
 */
export const testimonialReleases = pgTable(
  "testimonial_releases",
  {
    id: text("id").primaryKey(),
    testimonialId: text("testimonial_id").notNull(),
    corsacDocumentId: text("corsac_document_id").unique("testimonial_releases_document_key"),
    templateId: text("template_id").notNull(),
    signerName: text("signer_name").notNull(),
    signerEmail: text("signer_email").notNull(),
    /** Null when it went to an address the studio knew. */
    signerTypedBy: text("signer_typed_by").references(() => users.id, { onDelete: "set null" }),
    wordsKey: text("words_key").notNull(),
    text: text("text"),
    shownAs: text("shown_as"),
    detail: text("detail"),
    attributionKey: text("attribution_key"),
    /** The made document's locked boxes, by id. */
    wordsBox: text("words_box"),
    nameBox: text("name_box"),
    /** Exactly the JSON as sent, kept to ask again under the same key. */
    instantiateBody: text("instantiate_body"),
    state: text("state").$type<ReleaseState>().notNull().default("sent"),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("testimonial_releases_testimonial_idx").on(t.testimonialId, t.sentAt.desc()),
    index("testimonial_releases_open_idx").on(t.checkedAt.asc().nullsFirst()).where(sql`state IN ('sending', 'sent')`),
    index("testimonial_releases_signed_idx").on(t.finishedAt, t.id).where(sql`state = 'signed'`),
    uniqueIndex("testimonial_releases_one_open").on(t.testimonialId).where(sql`state IN ('sending', 'sent')`),
  ],
);

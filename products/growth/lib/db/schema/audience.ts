import { sql } from "drizzle-orm";
import { bigint, boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";

// Mirrors the audience migrations: change both together.

export type ContactSource = "added" | "import" | "form" | "fennec" | "guide";

/** What Growth shows of them without owning it. */
export interface FennecRecord {
  url: string;
  jobTitle: string | null;
  leadSource: string | null;
  /** Null when they have not. */
  unsubscribedAt: string | null;
  updatedAt: string;
  /** When a tool last changed their company, job title or lead source in Fennec, or undid an archive, as last read. */
  fieldsByToolAt?: string | null;
  /** Kept only when Fennec sends it. The main number's country, never the number. */
  country?: string | null;
  phoneCountry?: string | null;
  hasPhone?: boolean;
  doNotCall?: boolean;
  linkedinUrl?: string | null;
  emailStatus?: string | null;
  ownerEmail?: string | null;
  leadId?: string | null;
  /** Their newest lead came through the company's own website, as Fennec says. */
  inbound?: boolean;
}
export type AudienceRule = "subscribed" | "customers" | "not_unsubscribed";
export type ConsentKind = "subscribed" | "unsubscribed" | "confirmed" | "pending";
export type ConsentBasis = "consent" | "customer" | "legitimate_interest" | "unknown";
export type ConsentSource = "member" | "agent" | "import" | "form" | "fennec" | "contact" | "journey";
export type SubscriptionState = "subscribed" | "unsubscribed" | "pending";
export type SuppressionReason = "unsubscribed" | "bounced" | "complained" | "manual" | "fennec";
/** `outreach`: a no to outreach is a no to all marketing mail. */
export type SuppressionSource = "member" | "agent" | "import" | "erase" | "provider" | "fennec" | "contact" | "outreach";
export type ImportKind = "csv" | "mailchimp";
export type ImportState = "draft" | "queued" | "running" | "done" | "failed";

export const contacts = pgTable(
  "contacts",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    normalizedEmail: text("normalized_email").notNull().unique("contacts_normalized_email_key"),
    firstName: text("first_name"),
    lastName: text("last_name"),
    company: text("company"),
    attributes: jsonb("attributes").$type<Record<string, string>>().notNull().default({}),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    source: text("source").notNull().$type<ContactSource>(),
    sourceDetail: text("source_detail"),
    fennecContactId: text("fennec_contact_id"),
    managedBy: text("managed_by").notNull().default("growth").$type<"growth" | "fennec">(),
    fennecRecord: jsonb("fennec_record").$type<FennecRecord>(),
    fennecSeenAt: timestamp("fennec_seen_at", { withTimezone: true }),
    /** Fennec no longer has it, so a person may erase its Growth data; null once found again. */
    fennecGoneAt: timestamp("fennec_gone_at", { withTimezone: true }),
    /** The newest lead's, or null. */
    fennecLeadStage: text("fennec_lead_stage"),
    fennecCompanyId: text("fennec_company_id"),
    /** The latest change to it was a tool's, so a journey it comes to match holds it for a person. */
    changedByTool: boolean("changed_by_tool").notNull().default(false),
    /** A date journey on its "added" day holds it for a person. */
    madeByTool: boolean("made_by_tool").notNull().default(false),
    /** A lift, a subscribe or a restore by a tool; a person's own clears it. */
    mailableByToolAt: timestamp("mailable_by_tool_at", { withTimezone: true }),
    /** What an ad audience sends (its address or a name); a person's edit of them clears it. */
    detailsByToolAt: timestamp("details_by_tool_at", { withTimezone: true }),
    /** ISO 639-1, as said; null, the company's default. */
    language: text("language"),
    /** A generated column. */
    searchText: text("search_text").generatedAlwaysAs(
      sql`lower(email || ' ' || coalesce(first_name, '') || ' ' || coalesce(last_name, '') || ' ' || coalesce(company, ''))`,
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    index("contacts_created_idx").on(t.createdAt.desc(), t.id.desc()).where(sql`archived_at IS NULL`),
    index("contacts_updated_idx").on(t.updatedAt.desc(), t.id.desc()).where(sql`archived_at IS NULL`),
    index("contacts_archived_idx").on(t.archivedAt.desc(), t.id.desc()).where(sql`archived_at IS NOT NULL`),
  ],
);

export const topics = pgTable(
  "topics",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    audienceRule: text("audience_rule").notNull().default("subscribed").$type<AudienceRule>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("topics_live_name_key").on(sql`lower(${t.name})`).where(sql`archived_at IS NULL`)],
);

/** Append-only, written only by lib/audience/consent.ts. */
export const consentEvents = pgTable("consent_events", {
  id: text("id").primaryKey(),
  /** The order of record, which a replay follows. */
  seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity(),
  contactId: text("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
  topicId: text("topic_id").notNull().references(() => topics.id),
  kind: text("kind").notNull().$type<ConsentKind>(),
  basis: text("basis").notNull().$type<ConsentBasis>(),
  source: text("source").notNull().$type<ConsentSource>(),
  evidence: jsonb("evidence").$type<Record<string, string | number | boolean | null>>().notNull().default({}),
  actorId: text("actor_id").references(() => users.id, { onDelete: "set null" }),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  /** An agent, or a person's assistant through a tool. */
  byTool: boolean("by_tool").notNull().default(false),
});

/** Derived from the last event, in that event's transaction. */
export const subscriptions = pgTable(
  "subscriptions",
  {
    contactId: text("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    topicId: text("topic_id").notNull().references(() => topics.id),
    state: text("state").notNull().$type<SubscriptionState>(),
    basis: text("basis").notNull().$type<ConsentBasis>(),
    eventId: text("event_id").notNull(),
    since: timestamp("since", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.contactId, t.topicId] }), index("subscriptions_topic_state_idx").on(t.topicId, t.state, t.contactId)],
);

/** A live row (no `removedAt`) is never mailed. */
export const suppressions = pgTable("suppressions", {
  normalizedEmail: text("normalized_email").primaryKey(),
  reason: text("reason").notNull().$type<SuppressionReason>(),
  source: text("source").notNull().$type<SuppressionSource>(),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  removedAt: timestamp("removed_at", { withTimezone: true }),
  removedBy: text("removed_by").references(() => users.id, { onDelete: "set null" }),
  fennecToldAt: timestamp("fennec_told_at", { withTimezone: true }),
  /** When the entry that was taken off went on the list. */
  fennecLiftOf: timestamp("fennec_lift_of", { withTimezone: true }),
  /** With the address of the person who took it off; null for the reader themselves. */
  fennecLiftAt: timestamp("fennec_lift_at", { withTimezone: true }),
  fennecLiftBy: text("fennec_lift_by"),
  /** Null while the ask waits. */
  fennecLiftAnswer: text("fennec_lift_answer").$type<FennecLiftAnswer>(),
});

/** `older`: that Fennec does not know the ask yet, and is asked again until it does. */
export type FennecLiftAnswer = "allowed" | "kept" | "nobody" | "older";

export type SegmentKind = "dynamic" | "frozen";

export const segments = pgTable(
  "segments",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    rules: jsonb("rules").$type<unknown>().notNull(),
    kind: text("kind").notNull().$type<SegmentKind>(),
    frozenFrom: text("frozen_from"),
    count: integer("count").notNull().default(0),
    countedAt: timestamp("counted_at", { withTimezone: true }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("segments_live_name_key").on(sql`lower(${t.name})`).where(sql`archived_at IS NULL`)],
);

export const segmentMembers = pgTable(
  "segment_members",
  {
    segmentId: text("segment_id").notNull().references(() => segments.id, { onDelete: "cascade" }),
    contactId: text("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.segmentId, t.contactId] })],
);

export interface ImportFile {
  /** Cleared once the import is over and the file deleted. */
  key: string | null;
  name: string;
  bytes: number;
  rows: number;
  headers: string[];
  part?: "subscribed" | "unsubscribed" | "cleaned" | "nonsubscribed";
  /** Dropped when the import starts. */
  preview?: string[][];
}

/** A list being brought in, run by the worker a page at a time. */
export const imports = pgTable("imports", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull().$type<ImportKind>(),
  state: text("state").notNull().$type<ImportState>(),
  files: jsonb("files").$type<ImportFile[]>().notNull().default([]),
  mapping: jsonb("mapping").$type<Record<string, string>>().notNull().default({}),
  topicId: text("topic_id").references(() => topics.id),
  sourceStatement: text("source_statement"),
  confirmedBy: text("confirmed_by").references(() => users.id, { onDelete: "set null" }),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  totalRows: integer("total_rows").notNull().default(0),
  nextRow: integer("next_row").notNull().default(0),
  added: integer("added").notNull().default(0),
  updated: integer("updated").notNull().default(0),
  unchanged: integer("unchanged").notNull().default(0),
  suppressed: integer("suppressed").notNull().default(0),
  skipped: integer("skipped").notNull().default(0),
  subscribed: integer("subscribed").notNull().default(0),
  skippedReasons: jsonb("skipped_reasons").$type<Record<string, number>>().notNull().default({}),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  byTool: boolean("by_tool").notNull().default(false),
});

export const importProblems = pgTable(
  "import_problems",
  {
    importId: text("import_id").notNull().references(() => imports.id, { onDelete: "cascade" }),
    fileIndex: integer("file_index").notNull(),
    line: integer("line").notNull(),
    reason: text("reason").notNull(),
    normalizedEmail: text("normalized_email"),
    cells: jsonb("cells").$type<string[]>().notNull().default([]),
  },
  (t) => [primaryKey({ columns: [t.importId, t.fileIndex, t.line] })],
);

export type ContactChangeKind = "tag" | "untag" | "subscribe" | "unsubscribe" | "archive" | "restore";
export type ContactChangeState = "running" | "done" | "failed";

export const contactChanges = pgTable(
  "contact_changes",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull().$type<ContactChangeKind>(),
    filter: jsonb("filter").$type<Record<string, unknown>>().notNull(),
    change: jsonb("change").$type<Record<string, unknown>>().notNull(),
    state: text("state").notNull().default("running").$type<ContactChangeState>(),
    matched: integer("matched").notNull(),
    read: integer("read").notNull().default(0),
    changed: integer("changed").notNull().default(0),
    inFennec: integer("in_fennec").notNull().default(0),
    // Their own unsubscribe, or waiting to confirm.
    leftTheirOwn: integer("left_their_own").notNull().default(0),
    leftConfirming: integer("left_confirming").notNull().default(0),
    cursor: text("cursor"),
    error: text("error"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    byTool: boolean("by_tool").notNull().default(false),
  },
  (t) => [index("contact_changes_running_idx").on(t.createdAt.desc()).where(sql`state = 'running'`)],
);

/** The key is an HMAC of the address under the app's secret, never the address. */
export const erasedNoes = pgTable("erased_noes", {
  key: text("key").primaryKey(),
  adsNo: boolean("ads_no").notNull().default(false),
  joinsStopped: boolean("joins_stopped").notNull().default(false),
  scoreStopped: boolean("score_stopped").notNull().default(false),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

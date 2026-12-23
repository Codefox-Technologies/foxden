import { sql } from "drizzle-orm";
import { bigint, boolean, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import type { SequenceDefinition, VariantKey } from "@/lib/outbound/definition";
import type { RegionRule } from "@/lib/outbound/rules/schema";
import { contacts } from "./audience";
import { users } from "./auth";

/**
 * Mirrors the outreach migrations: change both together. Outbound's columns on scoring's tables are in scoring's
 * file, and its columns on the settings row in `./ops.ts`.
 */

export type OutreachDomainStatus = "unchecked" | "passing" | "failing";
export type OutreachMailboxProvider = "google" | "microsoft" | "smtp" | "practice";
export type OutreachMailboxState = "connecting" | "active" | "paused" | "disconnected" | "removed";
export type OutreachPausedReason = "blocked" | "bounces" | "domain" | "connection" | "person" | "owner_left";

/** Moved only after what was read commits. */
export type OutreachSyncCursor =
  | { kind: "imap"; uid_validity: number; last_uid: number; junk?: { folder: string; uid_validity: number; last_uid: number } }
  | { kind: "gmail"; history_id: string }
  | { kind: "graph"; delta_link: string; junk_link?: string };

/** Read in each person's zone. */
export interface OutreachWindow {
  days: Array<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun">;
  from: string;
  to: string;
}

/** `hard` in its last `of_last` sends, or `per_day` in a UTC day. */
export interface OutreachBouncePause {
  of_last: number;
  hard: number;
  per_day: number;
}

export const outreachDomains = pgTable(
  "outreach_domains",
  {
    id: text("id").primaryKey(),
    domain: text("domain").notNull(),
    organisation: text("organisation").notNull(),
    status: text("status").notNull().default("unchecked").$type<OutreachDomainStatus>(),
    checks: jsonb("checks").$type<Record<string, unknown>>(),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    failedRuns: integer("failed_runs").notNull().default(0),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    /** Null to try Google's and Microsoft's. */
    dkimSelector: text("dkim_selector"),
  },
  (t) => [uniqueIndex("outreach_domains_live_key").on(t.domain).where(sql`removed_at IS NULL`)],
);

export const outreachMailboxes = pgTable(
  "outreach_mailboxes",
  {
    id: text("id").primaryKey(),
    domainId: text("domain_id")
      .notNull()
      .references(() => outreachDomains.id),
    address: text("address").notNull(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id),
    provider: text("provider").notNull().$type<OutreachMailboxProvider>(),
    /** Sealed: never in a tool's answer. */
    secretBox: text("secret_box"),
    signature: text("signature").notNull().default(""),
    state: text("state").notNull().default("connecting").$type<OutreachMailboxState>(),
    pausedReason: text("paused_reason").$type<OutreachPausedReason>(),
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    pausedBy: text("paused_by").references(() => users.id, { onDelete: "set null" }),
    rampStartedOn: date("ramp_started_on", { mode: "string" }),
    rampWeeksBack: integer("ramp_weeks_back").notNull().default(0),
    ceiling: integer("ceiling"),
    syncCursor: jsonb("sync_cursor").$type<OutreachSyncCursor>(),
    syncedAt: timestamp("synced_at", { withTimezone: true }),
    syncFailures: integer("sync_failures").notNull().default(0),
    syncError: text("sync_error"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("outreach_mailboxes_live_key").on(t.address).where(sql`removed_at IS NULL`),
    index("outreach_mailboxes_owner_idx").on(t.ownerId).where(sql`removed_at IS NULL`),
  ],
);

/** Sealed. */
export const outreachTokens = pgTable("outreach_tokens", {
  mailboxId: text("mailbox_id")
    .primaryKey()
    .references(() => outreachMailboxes.id),
  provider: text("provider").notNull().$type<"google" | "microsoft">(),
  accountEmail: text("account_email").notNull(),
  scopes: text("scopes").array().notNull(),
  sealed: text("sealed").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** The CHECK keeps `sent` at most `cap`. */
export const outreachMailboxDays = pgTable(
  "outreach_mailbox_days",
  {
    mailboxId: text("mailbox_id")
      .notNull()
      .references(() => outreachMailboxes.id),
    day: date("day", { mode: "string" }).notNull(),
    cap: integer("cap").notNull(),
    sent: integer("sent").notNull().default(0),
    /** Replies to someone who wrote back: outside the cap, counted apart. */
    conversation: integer("conversation").notNull().default(0),
    bounced: integer("bounced").notNull().default(0),
    blocked: integer("blocked").notNull().default(0),
    replied: integer("replied").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.mailboxId, t.day] })],
);

export type OutreachRuleVia = "migration" | "screen" | "tool";

/** `*` always exists. */
export const outreachRules = pgTable("outreach_rules", {
  region: text("region").primaryKey(),
  currentVersion: integer("current_version").notNull(),
  preset: text("preset"),
  switchedOnBy: text("switched_on_by").references(() => users.id, { onDelete: "set null" }),
  switchedOnAt: timestamp("switched_on_at", { withTimezone: true }),
  checkedBy: text("checked_by").references(() => users.id, { onDelete: "set null" }),
  checkedAt: timestamp("checked_at", { withTimezone: true }),
  checkedNote: text("checked_note"),
  libraryFileId: text("library_file_id"),
});

/** Every version is kept: the runtime login may add one and set `ended_at`, nothing else. */
export const outreachRuleVersions = pgTable(
  "outreach_rule_versions",
  {
    id: text("id").primaryKey(),
    region: text("region").notNull(),
    version: integer("version").notNull(),
    rule: jsonb("rule").$type<RegionRule>().notNull(),
    changedBy: text("changed_by").references(() => users.id, { onDelete: "set null" }),
    changedVia: text("changed_via").notNull().$type<OutreachRuleVia>(),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
    note: text("note"),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [unique("outreach_rule_versions_region_version_key").on(t.region, t.version)],
);

export type BlockedCompanyWhy = "customer" | "partner" | "rival" | "asked" | "other";

export const outreachBlockedCompanies = pgTable("outreach_blocked_companies", {
  domain: text("domain").primaryKey(),
  why: text("why").notNull().$type<BlockedCompanyWhy>(),
  note: text("note"),
  addedBy: text("added_by").references(() => users.id, { onDelete: "set null" }),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
});

export interface FitCriteria {
  roles: string[];
  seniorities: string[];
  industries: string[];
  sizes: { min: number | null; max: number | null };
  regions: string[];
  score?: { at_least?: number; band?: string };
  exclude: { customers: boolean; open_deals: boolean };
}

export type ProspectState = "new" | "ready" | "in_sequence" | "reached" | "replied" | "not_a_fit" | "left_alone";
export type ProspectRegionHow = "fennec" | "company" | "phone" | "domain_guess" | "person";
export type ProspectSource = "fennec" | "lusha" | "acquisition" | "listening" | "scoring" | "agent" | "person" | "import" | "journey";
export type AddressVerdict = "ok" | "no_mx" | "throwaway" | "invalid" | "fennec_invalid";

export const prospectFits = pgTable("prospect_fits", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  criteria: jsonb("criteria").$type<FitCriteria>().notNull(),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const prospects = pgTable(
  "prospects",
  {
    id: text("id").primaryKey(),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    fitId: text("fit_id").references(() => prospectFits.id),
    state: text("state").notNull().default("new").$type<ProspectState>(),
    region: text("region"),
    regionHow: text("region_how").$type<ProspectRegionHow>(),
    addressKind: text("address_kind").notNull().default("named").$type<"named" | "role" | "personal">(),
    soleTrader: boolean("sole_trader"),
    subscriber: text("subscriber").notNull().default("unknown").$type<"corporate" | "individual" | "unknown">(),
    subscriberEvidence: jsonb("subscriber_evidence").$type<{ kind: "companies_house" | "person"; ref: string | null; at: string; by: string | null }>(),
    publishedUrl: text("published_url"),
    addressCheck: jsonb("address_check").$type<{ verdict: AddressVerdict; at: string }>(),
    source: text("source").notNull().$type<ProspectSource>(),
    decidedBy: text("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("prospects_contact_key").on(t.contactId), index("prospects_fit_idx").on(t.fitId, t.state)],
);

export type ReasonKind = "signal" | "job_ad" | "news" | "reply" | "event" | "person" | "agent" | "score" | "activity";

export const prospectReasons = pgTable(
  "prospect_reasons",
  {
    id: text("id").primaryKey(),
    prospectId: text("prospect_id").references(() => prospects.id, { onDelete: "cascade" }),
    companyKey: text("company_key"),
    kind: text("kind").notNull().$type<ReasonKind>(),
    words: text("words").notNull(),
    sourceUrl: text("source_url"),
    sourceRef: text("source_ref"),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    addedBy: text("added_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("prospect_reasons_prospect_idx").on(t.prospectId, t.seenAt.desc()).where(sql`prospect_id IS NOT NULL`),
    index("prospect_reasons_company_idx").on(t.companyKey, t.seenAt.desc()).where(sql`company_key IS NOT NULL`),
  ],
);

export type ChannelPermissionChannel = "outreach" | "whatsapp";
/** `lifted`: a manager took them off the do-not-mail list by hand, their No to the ask with it. */
export type ChannelPermissionState = "granted" | "withdrawn" | "refused" | "lifted";
export type ChannelPermissionSource = "ask_page" | "form" | "person" | "culpeo" | "import";

/** Append-only: the latest row per contact and channel is the state. */
export const channelPermissions = pgTable(
  "channel_permissions",
  {
    id: text("id").primaryKey(),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    channel: text("channel").notNull().$type<ChannelPermissionChannel>(),
    state: text("state").notNull().$type<ChannelPermissionState>(),
    wording: text("wording"),
    source: text("source").notNull().$type<ChannelPermissionSource>(),
    evidence: jsonb("evidence").$type<Record<string, string | number | boolean | null>>(),
    recordedBy: text("recorded_by").references(() => users.id, { onDelete: "set null" }),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("channel_permissions_contact_idx").on(t.contactId, t.channel, t.at.desc())],
);

export type SequenceState = "draft" | "live" | "paused" | "archived";
export type SequenceVersionState = "draft" | "waiting" | "live" | "retired";
export type OutreachEnrolmentState = "waiting" | "active" | "paused" | "finished" | "stopped";
/** While waiting: a tool asked; its daily limit; a rule change; the sequence is not live yet; the handover. */
export type EnrolmentHeldBy = "ask" | "daily_limit" | "rule_change" | "start" | "handover" | "entries_off" | "changed";
export type EnrolmentStopReason =
  | "replied"
  | "booked"
  | "opted_out"
  | "suppressed"
  | "bounced"
  | "company_replied"
  | "in_deal"
  | "removed"
  | "left_out"
  | "fennec_gone"
  | "mailbox_removed"
  | "asked_once_no_answer"
  | "rule"
  | "person"
  | "talked";
/** `system`: Growth itself (a reply read, a link pressed, a rule, another product's event). */
export type OutreachVia = "screen" | "tool" | "system";
/** As Arctic said it. ISO times. */
export interface EnrolmentBooking {
  meeting_id: string;
  state: "booked" | "moved" | "cancelled";
  booked_at: string;
  /** Null while Arctic never said one. */
  starts_at: string | null;
  moved_at: string | null;
  cancelled_at: string | null;
  cancelled_by: "guest" | "host" | null;
}
export type EnrolmentEnteredVia = "screen" | "tool" | "rule" | "journey" | "handover";
export type EnrolmentStepKind = "email" | "call" | "linkedin" | "whatsapp" | "task";
export type EnrolmentStepState = "due" | "claimed" | "sent" | "in_doubt" | "failed" | "skipped" | "open" | "done" | "withdrawn";

/**
 * Fixed when they are released: nothing of it is written later. The foot is the lines the rule that applies adds, the
 * stop line among them, with that rule's version.
 */
export interface EnrolmentFrozen {
  reason?: string | null;
  /** By step id. */
  lines?: Record<string, string>;
  /** By step id. */
  variants?: Record<string, VariantKey>;
  booking_link?: string | null;
  /** Part of the print. */
  decision?: "allowed" | "ask_once";
  sender_name?: string;
  signature?: string;
  foot?: { lines: string[]; rule_version_id: string };
  /**
   * The sentence for someone Fennec has as a customer or in an open deal, until a person decides on it. Not in the
   * print.
   */
  in_deal?: string;
}

export const sequences = pgTable(
  "sequences",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    state: text("state").notNull().default("draft").$type<SequenceState>(),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "set null" }),
    timeZone: text("time_zone").notNull(),
    dailyNew: integer("daily_new").notNull().default(25),
    ruleEntries: boolean("rule_entries").notNull().default(true),
    fennecSequenceId: text("fennec_sequence_id"),
    pausedBy: text("paused_by").references(() => users.id, { onDelete: "set null" }),
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    index("sequences_list_idx").on(t.updatedAt.desc(), t.id.desc()),
    uniqueIndex("sequences_fennec_key").on(t.fennecSequenceId).where(sql`fennec_sequence_id IS NOT NULL`),
  ],
);

/** One draft (or waiting), one live, older ones retired. */
export const sequenceVersions = pgTable(
  "sequence_versions",
  {
    id: text("id").primaryKey(),
    sequenceId: text("sequence_id")
      .notNull()
      .references(() => sequences.id),
    number: integer("number").notNull(),
    state: text("state").notNull().$type<SequenceVersionState>(),
    definition: jsonb("definition").$type<SequenceDefinition>().notNull(),
    revision: integer("revision").notNull().default(1),
    /** Recomputed on every save. */
    fingerprint: text("fingerprint").notNull(),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    askedPrint: text("asked_print"),
    releasedBy: text("released_by").references(() => users.id, { onDelete: "set null" }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedPrint: text("released_print"),
    sentBackBy: text("sent_back_by").references(() => users.id, { onDelete: "set null" }),
    sentBackAt: timestamp("sent_back_at", { withTimezone: true }),
    sentBackNote: text("sent_back_note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("sequence_versions_number_key").on(t.sequenceId, t.number),
    uniqueIndex("sequence_versions_one_live").on(t.sequenceId).where(sql`state = 'live'`),
    uniqueIndex("sequence_versions_one_draft").on(t.sequenceId).where(sql`state IN ('draft', 'waiting')`),
  ],
);

export const enrolments = pgTable(
  "enrolments",
  {
    id: text("id").primaryKey(),
    sequenceId: text("sequence_id")
      .notNull()
      .references(() => sequences.id),
    versionId: text("version_id")
      .notNull()
      .references(() => sequenceVersions.id),
    /** Null once erased: the counts stay, the person does not. */
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    prospectId: text("prospect_id").references(() => prospects.id, { onDelete: "set null" }),
    mailboxId: text("mailbox_id").references(() => outreachMailboxes.id),
    state: text("state").notNull().$type<OutreachEnrolmentState>(),
    heldBy: text("held_by").$type<EnrolmentHeldBy>(),
    stopReason: text("stop_reason").$type<EnrolmentStopReason>(),
    /** Why, in a sentence, when the reason alone does not say it. */
    stopWords: text("stop_words"),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    stoppedBy: text("stopped_by").references(() => users.id, { onDelete: "set null" }),
    stoppedVia: text("stopped_via").$type<OutreachVia>(),
    /** A booking through the email's link, and what became of it in Arctic (0334); null for none. */
    booking: jsonb("booking").$type<EnrolmentBooking>(),
    stepId: text("step_id"),
    nextAt: timestamp("next_at", { withTimezone: true }),
    pausedUntil: timestamp("paused_until", { withTimezone: true }),
    basis: text("basis").notNull().$type<"cold" | "customer" | "enquired" | "consented">(),
    region: text("region").notNull(),
    ruleVersionId: text("rule_version_id")
      .notNull()
      .references(() => outreachRuleVersions.id),
    addressKind: text("address_kind").notNull().$type<"named" | "role" | "personal">(),
    subscriber: text("subscriber").notNull().$type<"corporate" | "individual" | "unknown">(),
    /** As released, lower case; null once erased. */
    address: text("address"),
    reasonId: text("reason_id").references(() => prospectReasons.id, { onDelete: "set null" }),
    frozen: jsonb("frozen").$type<EnrolmentFrozen>().notNull().default({}),
    linesBy: text("lines_by").$type<"person" | "agent" | "studio">(),
    /** The first email's. */
    thread: jsonb("thread").$type<{ message_id: string; provider_thread: string | null; subject: string }>(),
    /** The print of what is waiting. */
    print: text("print"),
    enteredBy: text("entered_by").references(() => users.id, { onDelete: "set null" }),
    enteredVia: text("entered_via").notNull().$type<EnrolmentEnteredVia>(),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    releasedBy: text("released_by").references(() => users.id, { onDelete: "set null" }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedPrint: text("released_print"),
    sentBackBy: text("sent_back_by").references(() => users.id, { onDelete: "set null" }),
    sentBackAt: timestamp("sent_back_at", { withTimezone: true }),
    sentBackNote: text("sent_back_note"),
    fennecEnrolmentId: text("fennec_enrolment_id"),
    journeyEnrolmentId: text("journey_enrolment_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("enrolments_one_live_per_sequence").on(t.sequenceId, t.contactId).where(sql`state IN ('waiting', 'active', 'paused')`),
    index("enrolments_due").on(t.nextAt).where(sql`state = 'active'`),
    index("enrolments_waiting").on(t.sequenceId, t.heldBy).where(sql`state = 'waiting'`),
    index("enrolments_contact_live").on(t.contactId).where(sql`state IN ('waiting', 'active', 'paused')`),
    index("enrolments_address_live").on(t.address).where(sql`state IN ('waiting', 'active', 'paused')`),
    index("enrolments_sequence_idx").on(t.sequenceId, t.createdAt.desc(), t.id.desc()),
  ],
);

/** Its id is the left part of the email's Message-ID. */
export const enrolmentSteps = pgTable(
  "enrolment_steps",
  {
    id: text("id").primaryKey(),
    enrolmentId: text("enrolment_id")
      .notNull()
      .references(() => enrolments.id),
    stepId: text("step_id").notNull(),
    kind: text("kind").notNull().$type<EnrolmentStepKind>(),
    variant: text("variant").$type<VariantKey>(),
    state: text("state").notNull().$type<EnrolmentStepState>(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    /** The 23 hours of looking in Sent count from here. */
    inDoubtAt: timestamp("in_doubt_at", { withTimezone: true }),
    /** The UTC day whose place in the mailbox's day the claim took. */
    claimedOn: date("claimed_on", { mode: "string" }),
    attempt: integer("attempt").notNull().default(0),
    messageId: text("message_id"),
    providerId: text("provider_id"),
    text: text("text"),
    links: text("links").array(),
    tracked: boolean("tracked").notNull().default(false),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    clickedAt: timestamp("clicked_at", { withTimezone: true }),
    skipReason: text("skip_reason"),
    outcome: jsonb("outcome").$type<Record<string, unknown>>(),
    doneBy: text("done_by").references(() => users.id, { onDelete: "set null" }),
    doneVia: text("done_via").$type<OutreachVia>(),
    doneAt: timestamp("done_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("enrolment_steps_step_key").on(t.enrolmentId, t.stepId),
    index("enrolment_steps_open").on(t.kind, t.state).where(sql`state IN ('due', 'claimed', 'open', 'in_doubt')`),
    index("enrolment_steps_calls_wrapped_idx").on(t.doneAt, t.id).where(sql`kind = 'call' AND state = 'done' AND done_via = 'system'`),
    uniqueIndex("enrolment_steps_message_key").on(t.messageId).where(sql`message_id IS NOT NULL`),
  ],
);

export type OutreachMessageKind = "reply" | "auto_reply" | "out_of_office" | "bounce_hard" | "bounce_soft" | "blocked" | "stop_request" | "unmatched" | "member_reply";
export type OutreachReplyLabel = "interested" | "not_now" | "wrong_person" | "left_alone" | "other";

export interface OutreachReplyDraft {
  text: string;
  print: string | null;
  asked_by: string | null;
  asked_at: string | null;
  note: string | null;
  state: "draft" | "waiting";
}

export const outreachMessages = pgTable(
  "outreach_messages",
  {
    id: text("id").primaryKey(),
    mailboxId: text("mailbox_id").references(() => outreachMailboxes.id),
    enrolmentId: text("enrolment_id").references(() => enrolments.id),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    stepRowId: text("step_row_id").references(() => enrolmentSteps.id),
    direction: text("direction").notNull().$type<"out" | "in">(),
    channel: text("channel").notNull().default("email").$type<"email" | "whatsapp">(),
    messageId: text("message_id"),
    inReplyTo: text("in_reply_to"),
    providerId: text("provider_id"),
    providerThread: text("provider_thread"),
    fromAddress: text("from_address"),
    toAddress: text("to_address"),
    subject: text("subject"),
    text: text("text"),
    kind: text("kind").$type<OutreachMessageKind>(),
    label: text("label").$type<OutreachReplyLabel>(),
    /** `rule`, `studio`, or a member's id. */
    labelledBy: text("labelled_by"),
    assignedTo: text("assigned_to").references(() => users.id, { onDelete: "set null" }),
    status: text("status").notNull().default("open").$type<"open" | "done">(),
    handledBy: text("handled_by").references(() => users.id, { onDelete: "set null" }),
    handledAt: timestamp("handled_at", { withTimezone: true }),
    draft: jsonb("draft").$type<OutreachReplyDraft>(),
    /** Matched only by its From address, which its provider could not show authenticated: a person looks at it. */
    unverified: boolean("unverified").notNull().default(false),
    at: timestamp("at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("outreach_messages_in_key").on(t.mailboxId, t.providerId).where(sql`direction = 'in'`),
    index("outreach_messages_waiting").on(t.at).where(sql`direction = 'in' AND status = 'open' AND kind IN ('reply', 'stop_request', 'unmatched')`),
    index("outreach_messages_enrolment_idx").on(t.enrolmentId, t.at).where(sql`enrolment_id IS NOT NULL`),
    index("outreach_messages_contact_idx").on(t.contactId, t.at).where(sql`contact_id IS NOT NULL`),
    index("outreach_messages_message_id_idx").on(t.messageId).where(sql`message_id IS NOT NULL`),
    index("outreach_messages_out_by_mailbox").on(t.mailboxId, t.at.desc()).where(sql`direction = 'out'`),
  ],
);

export const outreachEvents = pgTable(
  "outreach_events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    stepRowId: text("step_row_id")
      .notNull()
      .references(() => enrolmentSteps.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().$type<"open" | "click">(),
    linkIndex: integer("link_index"),
    at: timestamp("at", { withTimezone: true }).notNull(),
    client: text("client").notNull(),
    automatic: boolean("automatic").notNull().default(false),
  },
  (t) => [index("outreach_events_step").on(t.stepRowId, t.kind)],
);

/** Once per ref; ids only. */
export const outreachFennecTold = pgTable(
  "outreach_fennec_told",
  {
    ref: text("ref").primaryKey(),
    kind: text("kind").notNull().$type<"outreach_sent" | "outreach_replied" | "outreach_linkedin" | "outreach_stopped" | "outreach_reason">(),
    toldAt: timestamp("told_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("outreach_fennec_told_at_idx").on(t.toldAt)],
);

export type OutreachDomainRow = typeof outreachDomains.$inferSelect;
export type OutreachMailboxRow = typeof outreachMailboxes.$inferSelect;
export type OutreachRuleVersionRow = typeof outreachRuleVersions.$inferSelect;
export type ProspectRow = typeof prospects.$inferSelect;
export type ProspectReasonRow = typeof prospectReasons.$inferSelect;
export type SequenceRow = typeof sequences.$inferSelect;
export type SequenceVersionRow = typeof sequenceVersions.$inferSelect;
export type EnrolmentRow = typeof enrolments.$inferSelect;
export type EnrolmentStepRow = typeof enrolmentSteps.$inferSelect;
export type OutreachMessageRow = typeof outreachMessages.$inferSelect;

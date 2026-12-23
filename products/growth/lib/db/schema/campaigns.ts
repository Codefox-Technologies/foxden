import { sql } from "drizzle-orm";
import { bigint, boolean, foreignKey, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import type { Counts } from "@/lib/campaigns/counts";
import type { Frozen } from "@/lib/campaigns/freeze";
import type { EmailDocument } from "@/lib/design/document";
import { users } from "./auth";
import { segments, topics } from "./audience";
import { templates } from "./design";
import { senders } from "./sending";

// Mirrors the campaigns' migrations: change both together.

export type CampaignState = "draft" | "waiting" | "scheduled" | "sending" | "paused" | "sent" | "cancelled";
export type CampaignStage = "write" | "audience" | "check" | "send";
export type CampaignAudience = "topic" | "segment";
export type PauseReason = "person" | "bounces" | "complaints" | "provider" | "domain" | "mail_off" | "blocked";
export type RecipientState = "queued" | "sending" | "sent" | "delivered" | "bounced" | "complained" | "skipped" | "failed";
export type SkipReason =
  | "unsubscribed"
  | "not_subscribed"
  | "basis"
  | "pending"
  | "suppressed"
  | "archived"
  | "topic_archived"
  | "no_address"
  | "erased"
  | "cancelled"
  /** Held back by the frequency cap. */
  | "capped";

export type Variant = "a" | "b" | "c";
export type SendTiming = "at_once" | "person_hour";
export type SendWindowHours = 6 | 12 | 24;
export type TestPhase = "testing" | "waiting" | "rest";
export type TestDecision = "clicks" | "tie" | "no_clicks" | "person";
export type TestWhat = "subject" | "body" | "sender";
/** An older test has only `subject` and reads as a subject test of two (`readTest`). */
export interface SubjectTest {
  /** Absent on an older test, of two subjects. */
  what?: TestWhat;
  versions?: 2 | 3;
  b?: { senderId?: string };
  c?: { subject?: string; senderId?: string };
  subject: string;
  /** Percent of the mailable audience, split evenly between the versions. */
  sharePercent: number;
  /** After the test has gone, before the better one goes to the rest. */
  waitMinutes: number;
  /** `auto`: Growth picks by people who clicked; `manual`: it waits for a manager. */
  pick: "auto" | "manual";
}

export const campaigns = pgTable(
  "campaigns",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    subject: text("subject").notNull().default(""),
    document: jsonb("document").$type<EmailDocument>().notNull(),
    templateId: text("template_id").references(() => templates.id, { onDelete: "set null" }),
    senderId: text("sender_id").references(() => senders.id),
    topicId: text("topic_id").references(() => topics.id),
    audience: text("audience").$type<CampaignAudience>(),
    segmentId: text("segment_id").references(() => segments.id),
    state: text("state").notNull().default("draft").$type<CampaignState>(),
    stage: text("stage").notNull().default("write").$type<CampaignStage>(),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    pauseReason: text("pause_reason").$type<PauseReason>(),
    pauseDetail: text("pause_detail"),
    pausedBy: text("paused_by").references(() => users.id, { onDelete: "set null" }),
    watchFrom: timestamp("watch_from", { withTimezone: true }),
    waitingUntil: timestamp("waiting_until", { withTimezone: true }),
    frozen: jsonb("frozen").$type<Frozen>(),
    /** Send even to people at the frequency cap. */
    pastCap: boolean("past_cap").notNull().default(false),
    fanoutAfter: text("fanout_after"),
    fanoutDone: boolean("fanout_done").notNull().default(false),
    sendChain: integer("send_chain").notNull().default(0),
    counts: jsonb("counts").$type<Counts>().notNull().default({} as Counts),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    releasedBy: text("released_by").references(() => users.id, { onDelete: "set null" }),
    preparedByAgent: boolean("prepared_by_agent").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    subjectTest: jsonb("subject_test").$type<SubjectTest>(),
    testPhase: text("test_phase").$type<TestPhase>(),
    testDecideAt: timestamp("test_decide_at", { withTimezone: true }),
    testWinner: text("test_winner").$type<Variant>(),
    testDecidedAt: timestamp("test_decided_at", { withTimezone: true }),
    testDecidedBy: text("test_decided_by").references(() => users.id, { onDelete: "set null" }),
    testDecision: text("test_decision").$type<TestDecision>(),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askedFor: timestamp("asked_for", { withTimezone: true }),
    askNote: text("ask_note"),
    fennecWaitSince: timestamp("fennec_wait_since", { withTimezone: true }),
    fennecWaitReason: text("fennec_wait_reason"),
    sentBackBy: text("sent_back_by").references(() => users.id, { onDelete: "set null" }),
    sentBackAt: timestamp("sent_back_at", { withTimezone: true }),
    sentBackReason: text("sent_back_reason"),
    approvedBy: text("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    releasedByAgent: boolean("released_by_agent").notNull().default(false),
    // The foreign keys are the migration's: naming the columns only, this module never imports journeys'.
    journeyId: text("journey_id"),
    journeyVersionId: text("journey_version_id"),
    journeyStepId: text("journey_step_id"),
    journeyRound: integer("journey_round"),
    // Null for the topic's default.
    archiveChoice: text("archive_choice").$type<"show" | "hide">(),
    feedId: text("feed_id"),
    sendTiming: text("send_timing").notNull().default("at_once").$type<SendTiming>(),
    sendWindowHours: smallint("send_window_hours").notNull().default(24).$type<SendWindowHours>(),
    releasedTranslations: jsonb("released_translations").$type<Record<string, { subject: string; document: EmailDocument }>>(),
  },
  (t) => [
    index("campaigns_list_idx").on(t.updatedAt.desc(), t.id.desc()),
    index("campaigns_due_idx").on(t.scheduledAt).where(sql`state = 'scheduled'`),
    index("campaigns_live_segment_idx").on(t.segmentId).where(sql`state IN ('draft', 'waiting', 'scheduled', 'sending', 'paused')`),
    index("campaigns_live_topic_idx").on(t.topicId).where(sql`state IN ('draft', 'waiting', 'scheduled', 'sending', 'paused')`),
    index("campaigns_waiting_idx").on(t.askedAt).where(sql`state = 'waiting'`),
    uniqueIndex("campaigns_journey_carrier_key").on(t.journeyVersionId, t.journeyStepId, t.journeyRound).where(sql`journey_id IS NOT NULL`),
    index("campaigns_journey_idx").on(t.journeyId, t.journeyStepId).where(sql`journey_id IS NOT NULL`),
  ],
);

export const campaignRecipients = pgTable(
  "campaign_recipients",
  {
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    contactId: text("contact_id").notNull(),
    email: text("email").notNull(),
    state: text("state").notNull().$type<RecipientState>(),
    skipReason: text("skip_reason").$type<SkipReason>(),
    suppression: text("suppression"),
    failure: text("failure"),
    bounce: text("bounce").$type<"hard" | "soft">(),
    providerMessageId: text("provider_message_id"),
    /** A retry in doubt goes only there. */
    firstProvider: text("first_provider"),
    attempts: integer("attempts").notNull().default(0),
    allowanceTaken: boolean("allowance_taken").notNull().default(false),
    /** The domain its message was counted against when claimed, so a give-back reaches the same one. */
    allowanceDomainId: text("allowance_domain_id"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    cappedAt: timestamp("capped_at", { withTimezone: true }),
    firstAttemptAt: timestamp("first_attempt_at", { withTimezone: true }),
    queuedAt: timestamp("queued_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    bouncedAt: timestamp("bounced_at", { withTimezone: true }),
    complainedAt: timestamp("complained_at", { withTimezone: true }),
    reportAt: timestamp("report_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    opens: integer("opens").notNull().default(0),
    clicks: integer("clicks").notNull().default(0),
    autoClicks: integer("auto_clicks").notNull().default(0),
    firstOpenedAt: timestamp("first_opened_at", { withTimezone: true }),
    lastOpenedAt: timestamp("last_opened_at", { withTimezone: true }),
    firstClickedAt: timestamp("first_clicked_at", { withTimezone: true }),
    lastClickedAt: timestamp("last_clicked_at", { withTimezone: true }),
    clickedLinks: text("clicked_links").array().notNull().default(sql`'{}'::text[]`),
    unsubscribedAt: timestamp("unsubscribed_at", { withTimezone: true }),
    fennecSentAt: timestamp("fennec_sent_at", { withTimezone: true }),
    fennecClickAt: timestamp("fennec_click_at", { withTimezone: true }),
    variant: text("variant").$type<Variant>(),
    inTest: boolean("in_test").notNull().default(false),
    /** `<version>:<condition id>`, as decided for this reader. */
    conditionsMet: text("conditions_met").array().notNull().default(sql`'{}'::text[]`),
    // When the row may go (null, at once); true, their own usual hour, false, the audience's.
    sendAt: timestamp("send_at", { withTimezone: true }),
    ownHour: boolean("own_hour"),
    /** Null for the email itself. */
    language: text("language"),
  },
  (t) => [
    primaryKey({ columns: [t.campaignId, t.contactId] }),
    index("campaign_recipients_state_idx").on(t.campaignId, t.state, t.contactId),
    index("campaign_recipients_message_idx").on(t.providerMessageId).where(sql`provider_message_id IS NOT NULL`),
    index("campaign_recipients_contact_idx").on(t.contactId),
    index("campaign_recipients_clicked_idx").on(t.contactId, t.lastClickedAt).where(sql`last_clicked_at IS NOT NULL`),
    index("campaign_recipients_capped_idx").on(t.cappedAt).where(sql`capped_at IS NOT NULL`),
    // The frequency cap's count of each person's copies in its window (lib/campaigns/cap.ts).
    index("campaign_recipients_cap_idx")
      .on(t.contactId, sql`(coalesce(${t.firstAttemptAt}, ${t.updatedAt}))`)
      .where(sql`allowance_taken AND state IN ('sending', 'sent', 'delivered', 'bounced', 'complained')`),
    index("campaign_recipients_send_at_idx").on(t.campaignId, t.state, t.sendAt).where(sql`send_at IS NOT NULL`),
    index("campaign_recipients_report_at_idx").on(sql`(coalesce(${t.sentAt}, ${t.firstAttemptAt}, ${t.queuedAt}))`),
  ],
);

export type LinkKind = "text" | "image" | "button" | "quote";
/** Its words are a web address, or it opens mail or a telephone. */
export type Untracked = "address" | "mail";

export const campaignLinks = pgTable(
  "campaign_links",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    position: integer("position").notNull(),
    blockId: text("block_id").notNull(),
    kind: text("kind").notNull().$type<LinkKind>(),
    destination: text("destination").notNull(),
    words: text("words").notNull().default(""),
    untracked: text("untracked").$type<Untracked>(),
    clicks: integer("clicks").notNull().default(0),
    people: integer("people").notNull().default(0),
  },
  (t) => [unique("campaign_links_position_key").on(t.campaignId, t.position)],
);

export type EmailEventType = "open" | "click";
export type EventClient = "mail_proxy" | "browser" | "other";

/** Swept after the instance's period. */
export const emailEvents = pgTable(
  "email_events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    campaignId: text("campaign_id").notNull(),
    contactId: text("contact_id").notNull(),
    type: text("type").notNull().$type<EmailEventType>(),
    linkId: text("link_id").references(() => campaignLinks.id),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    client: text("client").$type<EventClient>(),
    automatic: boolean("automatic").notNull().default(false),
  },
  (t) => [
    foreignKey({ name: "email_events_recipient_fkey", columns: [t.campaignId, t.contactId], foreignColumns: [campaignRecipients.campaignId, campaignRecipients.contactId] }),
    index("email_events_campaign_idx").on(t.campaignId, t.type, t.at),
    index("email_events_contact_idx").on(t.contactId, t.at),
    index("email_events_at_idx").on(t.at),
  ],
);

export type CampaignTranslationState = "draft" | "ready";

/** A tool may write one, only a person readies it. */
export const campaignTranslations = pgTable(
  "campaign_translations",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    language: text("language").notNull(),
    subject: text("subject").notNull().default(""),
    document: jsonb("document").$type<EmailDocument>().notNull(),
    state: text("state").$type<CampaignTranslationState>().notNull().default("draft"),
    readiedBy: text("readied_by").references(() => users.id, { onDelete: "set null" }),
    readiedAt: timestamp("readied_at", { withTimezone: true }),
    madeBy: text("made_by").references(() => users.id, { onDelete: "set null" }),
    madeByTool: boolean("made_by_tool").notNull().default(false),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedByTool: boolean("updated_by_tool").notNull().default(false),
    /** Older when the campaign's subject and email change after a person marked it ready. */
    baseVersion: text("base_version"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("campaign_translations_language_key").on(t.campaignId, t.language)],
);

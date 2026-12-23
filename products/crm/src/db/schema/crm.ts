import { sql, type SQL } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

function sqlNotNull(col: AnyPgColumn): SQL {
  return sql`${col} IS NOT NULL`;
}
import { users } from "./auth";
import { activityKind, contactSource, dealStatus, subjectType } from "./enums";
import { priceLists } from "./products";
import type { Hue } from "@/common/tones";
import type { StageRole } from "@/modules/pipelines/roles";

export const brands = pgTable("brands", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  fromEmail: text("from_email"),
  fromName: text("from_name"),
  /** The "us" party on prepared paper (0078). */
  signatoryName: text("signatory_name"),
  signatoryTitle: text("signatory_title"),
  signatoryEmail: text("signatory_email"),
  /** An https link, printed at the top of its quotes (0150). */
  logoUrl: text("logo_url"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const companies = pgTable(
  "companies",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    normalizedName: text("normalized_name"),
    website: text("website"),
    // NULL = typed or imported by a person; "email_domain" = filled in from its people's work email addresses
    // (modules/companies/website-from-email.ts).
    websiteSource: text("website_source"),
    phone: text("phone"),
    notes: text("notes"),
    // The size band is validated in-app via COMPANY_SIZES. Contact refs are forward declarations, resolved
    // lazily by drizzle.
    linkedinUrl: text("linkedin_url"),
    vertical: text("vertical"),
    companySize: text("company_size"),
    // Country/region the company is based in (free text).
    location: text("location"),
    // Logo, palette and fonts scraped from the website (modules/brand-kit). One JSONB blob because Arctic
    // consumes it whole; brandKitAt is the scrape timestamp (null = never).
    brandKit: jsonb("brand_kit"),
    brandKitAt: timestamp("brand_kit_at", { withTimezone: true }),
    accountOwnerId: text("account_owner_id").references(() => users.id, {
      onDelete: "set null",
    }),
    // Which partner introduced this organisation. Plain text: the FK and ON DELETE RESTRICT live in the
    // migration, to avoid a partners and crm import cycle.
    partnerId: text("partner_id"),
    primaryContactId: text("primary_contact_id").references((): AnyPgColumn => contacts.id, { onDelete: "set null" }),
    decisionMakerId: text("decision_maker_id").references((): AnyPgColumn => contacts.id, { onDelete: "set null" }),
    // Flagged by an admin (migration 0091): left out of every number, with everything under it (see
    // modules/test-records).
    isTest: boolean("is_test").notNull().default(false),
    // Keyed by each field's key (migration 0116; modules/custom-fields). Always an object; {} is no values.
    customFields: jsonb("custom_fields").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("companies_normalized_name_idx").on(t.normalizedName),
    index("companies_partner_idx").on(t.partnerId),
    // The GIN trigram index on normalized_name lives in the migration: drizzle can't express `gin_trgm_ops`.
  ],
);

/**
 * Curated company-name equivalences (dedup layer 4). `alias` is a normalized name that should resolve to
 * `companyId`, in either direction: the escape hatch for cases the other layers get wrong.
 */
export const companyAliases = pgTable(
  "company_aliases",
  {
    id: text("id").primaryKey(),
    alias: text("alias").notNull(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    uniqueIndex("company_aliases_alias_company_uq").on(t.alias, t.companyId),
    index("company_aliases_alias_idx").on(t.alias),
  ],
);

/** Values that must be tunable WITHOUT a deploy: one row per live knob, read at query time. */
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by").references(() => users.id, {
    onDelete: "set null",
  }),
});

/**
 * The settings `lead_sources` / `company_sizes` stay the ordered active list; a value with no row reads as
 * before (`modules/settings/picklists.ts`, migration 0115). The table still has 0141's unused `cumulative`
 * column, undeclared here.
 */
export const picklistOptions = pgTable(
  "picklist_options",
  {
    list: text("list").notNull(),
    value: text("value").notNull(),
    label: text("label"),
    color: text("color"),
    isDefault: boolean("is_default").notNull().default(false),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** A company size band's lowest headcount (0202): what an enrichment maps a headcount by. Null elsewhere. */
    minHeadcount: integer("min_headcount"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.list, t.value] }),
    // One default a list, enforced by the database.
    uniqueIndex("picklist_options_one_default").on(t.list).where(sql`${t.isDefault}`),
  ],
);

/**
 * Ordered option lists an admin edits (migration 0136): call outcomes, disqualify reasons, lost reasons
 * and (0143) the lead stages (`modules/settings/option-lists.ts`).
 */
export const optionListItems = pgTable(
  "option_list_items",
  {
    list: text("list").notNull(),
    key: text("key").notNull(),
    label: text("label").notNull(),
    position: integer("position").notNull(),
    active: boolean("active").notNull().default(true),
    /**
     * What the option does that a rule reads (0142): one of the list's `OPTION_ROLES`, else null. The rules
     * ask a lead stage's role instead of its key.
     */
    role: text("role"),
    /** A lead stage on the pipeline side of the outreach line. */
    pipeline: boolean("pipeline").notNull().default(false),
    /** A lead stage a lead converts to an opportunity from. */
    converts: boolean("converts").notNull().default(false),
    /** A lead stage worked on the Opportunities board, not in the Leads bucket (migration 0196). */
    onBoard: boolean("on_board").notNull().default(false),
    /** A paper kind's own Corsac template (migration 0171); null: the brand's, from paper_templates. */
    templateId: text("template_id"),
    /** A call outcome's stages (migration 0195): before_meeting, discovery, or null for always. */
    offeredAt: text("offered_at"),
    /** A call outcome's words in a dialer's disposition (migration 0195). */
    dialerWords: text("dialer_words").array().notNull().default([]),
    /** A no_contact call outcome's words in a voicemail greeting's transcript (migration 0195). */
    voicemailWords: text("voicemail_words").array().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.list, t.key] })],
);

/**
 * A record keeps its values in its `custom_fields` object under each field's `key`, which never changes;
 * `options` is a select's [{value, label, tone, archived}] in order (migration 0116).
 */
export const customFieldDefs = pgTable(
  "custom_fields",
  {
    id: text("id").primaryKey(),
    entity: text("entity").notNull(),
    key: text("key").notNull(),
    label: text("label").notNull(),
    type: text("type").notNull(),
    options: jsonb("options").$type<Array<{ value: string; label: string; tone?: string | null; archived?: boolean }>>().notNull().default([]),
    inList: boolean("in_list").notNull().default(false),
    position: integer("position").notNull(),
    /** A relation's record type (migration 0124); null on every other type. */
    target: text("target"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("custom_fields_entity_key_key").on(t.entity, t.key)],
);

export const contacts = pgTable(
  "contacts",
  {
    id: text("id").primaryKey(),
    companyId: text("company_id").references(() => companies.id, {
      onDelete: "set null",
    }),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull().default(""),
    email: text("email"),
    normalizedEmail: text("normalized_email"),
    // `phone` is the primary MOBILE line: normalized_phone drives dedup and call attribution.
    // hqPhone/directPhone are display-only: HQ is a shared switchboard, so it must not feed identity matching.
    phone: text("phone"),
    normalizedPhone: text("normalized_phone"),
    hqPhone: text("phone_hq"),
    directPhone: text("phone_direct"),
    // A durable flag any dialer must honour. Enrichment sets it from Lusha's DNC signal; reps can toggle it.
    doNotCall: boolean("do_not_call").notNull().default(false),
    // The email counterpart of `doNotCall`: set by the List-Unsubscribe header or the footer link.
    // `queueTemplateEmail` honours it before a message is ever written.
    emailUnsubscribedAt: timestamp("email_unsubscribed_at", {
      withTimezone: true,
    }),
    jobTitle: text("job_title"),
    linkedinUrl: text("linkedin_url"),
    // Qualification fields shared with leads (carried across on convert).
    leadSource: text("lead_source"),
    vertical: text("vertical"),
    companySize: text("company_size"),
    // Country/region the contact is based in (free text).
    location: text("location"),
    // Which partner introduced this person. Plain text: FK and ON DELETE RESTRICT in the migration (see
    // companies.partnerId).
    partnerId: text("partner_id"),
    // A key of the `language` option list (migration 0205), held to it by a foreign key.
    preferredLanguage: text("preferred_language").notNull().default("en"),
    source: contactSource("source").notNull().default("manual"),
    sourceDetail: text("source_detail"),
    notes: text("notes"),
    avatarUrl: text("avatar_url"),
    avatarSource: jsonb("avatar_source").$type<{ pageUrl: string; imageUrl: string; matchedName: string; method: string }>(),
    avatarCheckedAt: timestamp("avatar_checked_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    // Keyed by each field's key (migration 0116; modules/custom-fields). Always an object; {} is no values.
    customFields: jsonb("custom_fields").$type<Record<string, unknown>>().notNull().default({}),
    // A marketing score for the person, sent by a linked product (migration 0229): the whole number, its
    // threshold's name, when it was worked out and the person's score page there. Null when none.
    growthScore: integer("growth_score"),
    growthScoreBand: text("growth_score_band"),
    growthScoreAt: timestamp("growth_score_at", { withTimezone: true }),
    growthScoreUrl: text("growth_score_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Made through the MCP rail (0228; set by the database's trigger, never by the app). */
    madeByTool: boolean("made_by_tool").notNull().default(false),
    /**
     * When the MCP rail made the contact or last changed its address or a name; a person's change clears it
     * (0228).
     */
    toolChangedAt: timestamp("tool_changed_at", { withTimezone: true }),
    /**
     * When the MCP rail last changed the company, job title or lead source, or undid an archive; a person's
     * change leaves it (0228).
     */
    toolFieldsChangedAt: timestamp("tool_fields_changed_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("contacts_normalized_email_uq").on(t.normalizedEmail).where(sqlNotNull(t.normalizedEmail)),
    uniqueIndex("contacts_normalized_phone_uq").on(t.normalizedPhone).where(sqlNotNull(t.normalizedPhone)),
    index("contacts_company_idx").on(t.companyId),
    index("contacts_source_idx").on(t.source),
    index("contacts_partner_idx").on(t.partnerId),
    // "Changed since" for a mirroring product (migration 0225, whose trigger stamps updated_at on every change
    // a writer did not stamp itself).
    index("contacts_updated_at_id_idx").on(t.updatedAt, t.id),
  ],
);

export const pipelines = pgTable(
  "pipelines",
  {
    id: text("id").primaryKey(),
    brandId: text("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    position: integer("position").notNull().default(0),
    // Out of every list of choices, kept for history.
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("pipelines_brand_idx").on(t.brandId)],
);

export const pipelineStages = pgTable(
  "pipeline_stages",
  {
    id: text("id").primaryKey(),
    pipelineId: text("pipeline_id")
      .notNull()
      .references(() => pipelines.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    position: integer("position").notNull(),
    isWon: boolean("is_won").notNull().default(false),
    isLost: boolean("is_lost").notNull().default(false),
    // Fixed weighted-pipeline probability (0-100). Null = no weight set (contributes 0 to the weighted
    // forecast). Never overwritten by an AI probability, which is stored per deal.
    probability: integer("probability"),
    pulseHandoffTrigger: boolean("pulse_handoff_trigger").notNull().default(false),
    // What the stage is for, which every rule reads instead of its name (migration 0137): one of STAGE_ROLES,
    // or null for an open stage no rule asks about. Won and lost are the flags.
    role: text("role").$type<StageRole>(),
    // The partner portal shows this stage's own name rather than its word for the stage's rung; false only for
    // a stage still carrying its seeded name.
    showsOwnName: boolean("shows_own_name").notNull().default(true),
    // One of HUES in common/tones.ts. Null is the hue of its place in the pipeline (stageHues).
    color: text("color").$type<Hue>(),
    // Days open in this stage before the board calls a deal stuck. Null is the team's deal_stuck_days.
    rottingDays: integer("rotting_days"),
    // The won stage: a win needs a company (migration 0197). On for every won stage before it, off for a new
    // one.
    needsCompany: boolean("needs_company").notNull().default(false),
    // Archived with its open deals moved elsewhere (archiveStage): out of every list of choices, kept so
    // history and reports still resolve.
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("pipeline_stages_pipeline_slug_uq").on(t.pipelineId, t.slug),
    uniqueIndex("pipeline_stages_one_pulse_handoff_trigger_uq")
      .on(t.pipelineId)
      .where(sql`${t.pulseHandoffTrigger}`),
    index("pipeline_stages_pipeline_idx").on(t.pipelineId),
  ],
);

export const deals = pgTable(
  "deals",
  {
    id: text("id").primaryKey(),
    pipelineId: text("pipeline_id")
      .notNull()
      .references(() => pipelines.id, { onDelete: "cascade" }),
    stageId: text("stage_id")
      .notNull()
      .references(() => pipelineStages.id),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    companyId: text("company_id").references(() => companies.id, {
      onDelete: "set null",
    }),
    ownerId: text("owner_id").references(() => users.id, {
      onDelete: "set null",
    }),
    // The partner credited for this opportunity, inherited on convert from the lead, contact or company. Plain
    // text; FK and RESTRICT in the migration.
    partnerId: text("partner_id"),
    // Set when convert-time inheritance found disagreeing partner sources; the lead's partner wins and this
    // flags the deal until a human confirms.
    partnerAttributionConflict: boolean("partner_attribution_conflict").notNull().default(false),
    // The partner's agreed share of the commission pool: numeric (a string), from 0 up to the pool. Binding
    // only once confirmed; the sales residual is derived, never stored.
    partnerPct: numeric("partner_pct", { precision: 5, scale: 2 }).notNull().default("0"),
    partnerPctConfirmedAt: timestamp("partner_pct_confirmed_at", {
      withTimezone: true,
    }),
    partnerPctConfirmedBy: text("partner_pct_confirmed_by").references(() => users.id, {
      onDelete: "set null",
    }),
    // When revenue was first collected from this referred client: the start of the partner's referral period.
    // The end date is derived, never stored. Human-entered.
    referralRevenueStartedOn: date("referral_revenue_started_on"),
    // Country/region the opportunity is based in (free text).
    location: text("location"),
    title: text("title").notNull(),
    valueCentimes: bigint("value_centimes", { mode: "bigint" }),
    currency: text("currency").notNull().default("USD"),
    expectedClose: date("expected_close"),
    status: dealStatus("status").notNull().default("open"),
    lostReason: text("lost_reason"),
    // Loss context captured on a closed-lost opportunity for the Win-Back Hub. All nullable.
    detailedExplanation: text("detailed_explanation"),
    objections: text("objections"),
    competitor: text("competitor"),
    previousProposal: text("previous_proposal"),
    whatWouldChange: text("what_would_change"),
    suggestedWinbackDate: date("suggested_winback_date"),
    /** When a won deal comes up for renewal; empty until somebody sets it. */
    renewsOn: date("renews_on"),
    wonAt: timestamp("won_at", { withTimezone: true }),
    lostAt: timestamp("lost_at", { withTimezone: true }),
    // Set once handed off: don't re-emit, show the link. The worker records the resulting Pulse organisation
    // id here.
    pulseHandoffAt: timestamp("pulse_handoff_at", { withTimezone: true }),
    // Frozen when qualification is queued: the Fennec company identity sent to Pulse, distinct from Pulse's
    // returned company id below.
    pulseFennecCompanyId: text("pulse_fennec_company_id"),
    pulseCompanyId: text("pulse_company_id"),
    pulseDiscoveryChannelId: text("pulse_discovery_channel_id"),
    pulseQualifiedAt: timestamp("pulse_qualified_at", { withTimezone: true }),
    agreedStartAt: timestamp("agreed_start_at", { withTimezone: true }),
    // By Corsac's clock, and which document it was. Written once, by whichever of the webhook or the nightly
    // paper sync sees it first (migration 0082).
    sowSignedAt: timestamp("sow_signed_at", { withTimezone: true }),
    sowCorsacDocumentId: text("sow_corsac_document_id"),
    stageEnteredAt: timestamp("stage_entered_at", { withTimezone: true }).notNull().defaultNow(),
    // Worker-computed deal-health columns (nightly job)
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }),
    idleDays: integer("idle_days").notNull().default(0),
    warmthScore: integer("warmth_score").notNull().default(50),
    // Flagged by an admin (migration 0091). Its company's flag counts too, at read time (see
    // modules/test-records).
    isTest: boolean("is_test").notNull().default(false),
    // Keyed by each field's key (migration 0116; modules/custom-fields). Always an object; {} is no values.
    customFields: jsonb("custom_fields").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("deals_pipeline_idx").on(t.pipelineId),
    index("deals_stage_idx").on(t.stageId),
    index("deals_contact_idx").on(t.contactId),
    index("deals_company_idx").on(t.companyId),
    index("deals_owner_idx").on(t.ownerId),
    index("deals_status_idx").on(t.status),
    index("deals_partner_idx").on(t.partnerId),
  ],
);

// An uploaded file, a metadata-only record, or both. `stored_name` is the generated on-disk filename;
// `file_name` is the user's, for display and download only. No filesystem path is ever built from user
// input. Money is bigint centimes.
export const proposals = pgTable(
  "proposals",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id")
      .notNull()
      .references(() => deals.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    proposalDate: date("proposal_date"),
    status: text("status"),
    valueCentimes: bigint("value_centimes", { mode: "bigint" }),
    currency: text("currency").notNull().default("USD"),
    notes: text("notes"),
    fileName: text("file_name"),
    storedName: text("stored_name"),
    contentType: text("content_type"),
    sizeBytes: integer("size_bytes"),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Quote columns (0075). A proposal with lines is a quote we built; one without is an uploaded document.
    // `quoteNo` is the customer-facing reference, per deal, and NULL for the uploaded ones.
    quoteNo: integer("quote_no"),
    /**
     * Stamped when the quote is made (0198), so a changed prefix numbers new quotes only and an old one prints
     * as it was sent.
     */
    quotePrefix: text("quote_prefix").notNull().default(""),
    /** Provenance only: the lines carry their own prices, so retiring the list cannot reprice a sent quote. */
    priceListId: text("price_list_id").references(() => priceLists.id, { onDelete: "set null" }),
    /** On top of whatever each line already carries. */
    discountPct: numeric("discount_pct", { precision: 5, scale: 2 }).notNull().default("0"),
    /**
     * Stamped when the quote was created, never read live, or raising the rate rewrites every quote already
     * sent.
     */
    taxPct: numeric("tax_pct", { precision: 5, scale: 2 }).notNull().default("0"),
  },
  (t) => [
    index("proposals_deal_idx").on(t.dealId),
    uniqueIndex("proposals_deal_quote_no_key").on(t.dealId, t.quoteNo).where(sqlNotNull(t.quoteNo)),
  ],
);

export const activities = pgTable(
  "activities",
  {
    id: text("id").primaryKey(),
    kind: activityKind("kind").notNull(),
    subjectType: subjectType("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    contactId: text("contact_id").references(() => contacts.id, {
      onDelete: "cascade",
    }),
    dealId: text("deal_id").references(() => deals.id, { onDelete: "cascade" }),
    actorUserId: text("actor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    body: text("body"),
    participants: jsonb("participants").$type<string[]>(),
    durationMinutes: integer("duration_minutes"),
    outcomeSummary: text("outcome_summary"),
    // For transcribed activities (Arctic meetings), null otherwise. TOAST-stored, so it never bloats a
    // timeline read that doesn't select it.
    transcript: text("transcript"),
    followUpTaskId: text("follow_up_task_id"),
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("activities_subject_idx").on(t.subjectType, t.subjectId, t.occurredAt),
    index("activities_contact_occurred_idx").on(t.contactId, t.occurredAt.desc()),
    // Backs the board's latest-activity-per-deal read (DISTINCT ON (deal_id)), and deal_id-only lookups by its
    // prefix.
    index("activities_deal_occurred_idx").on(t.dealId, t.occurredAt.desc()),
  ],
);

export const tasks = pgTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    body: text("body"),
    subjectType: subjectType("subject_type"),
    subjectId: text("subject_id"),
    contactId: text("contact_id").references(() => contacts.id, {
      onDelete: "cascade",
    }),
    dealId: text("deal_id").references(() => deals.id, { onDelete: "cascade" }),
    // The FK and cascade to partners are in SQL (migration 0056), to avoid a crm and partners import cycle.
    partnerId: text("partner_id"),
    // The missed inbound call this task is chasing, null on every other task. The FK and cascade to calls are
    // in SQL (migration 0076), to avoid an import cycle.
    callId: text("call_id"),
    ownerId: text("owner_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    dueAt: timestamp("due_at", { withTimezone: true }),
    // 'call' | 'email', picked by a human; null for system-created tasks.
    kind: text("kind"),
    slaKind: text("sla_kind"), // 'first_response' | null
    escalatedAt: timestamp("escalated_at", { withTimezone: true }),
    // Reminder windows already pushed for this task ('due_1h','due_15m','due_now'), so the worker fires each
    // exactly once.
    remindersSent: text("reminders_sent").array().notNull().default([]),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("tasks_owner_idx").on(t.ownerId),
    index("tasks_due_idx").on(t.dueAt),
    index("tasks_deal_idx").on(t.dealId),
    index("tasks_contact_idx").on(t.contactId),
    index("tasks_partner_idx").on(t.partnerId),
    // One kickoff per won deal, whatever re-runs (migration 0084).
    uniqueIndex("tasks_one_kickoff_per_deal").on(t.dealId).where(sql`${t.slaKind} = 'kickoff'`),
  ],
);

/**
 * A no to email whose person was deleted (migration 0237 is normative), by a keyed code of the address:
 * `modules/messaging/unsubscribe.ts` alone reads and writes it.
 */
export const keptUnsubscribes = pgTable("kept_unsubscribes", {
  code: text("code").primaryKey(),
  unsubscribedAt: timestamp("unsubscribed_at", { withTimezone: true }).notNull(),
  link: boolean("link").notNull(),
  asked: jsonb("asked").$type<import("@/modules/messaging/unsubscribe").KeptAsk[]>().notNull().default([]),
});

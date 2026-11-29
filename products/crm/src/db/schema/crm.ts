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
  /** Who signs contracts for this brand — the "us" party on prepared paper (0078). */
  signatoryName: text("signatory_name"),
  signatoryTitle: text("signatory_title"),
  signatoryEmail: text("signatory_email"),
  /** An https link to the brand's logo, printed at the top of its quotes (0150). */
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
    // NULL = typed or imported by a person; "email_domain" = filled in from its
    // people's work email addresses (modules/companies/website-from-email.ts).
    websiteSource: text("website_source"),
    phone: text("phone"),
    notes: text("notes"),
    // Bastian's Company records (#6). Text-backed size band (validated in-app via
    // COMPANY_SIZES). The three FKs are nullable; contact refs are forward
    // declarations (contacts is defined below) resolved lazily by drizzle.
    linkedinUrl: text("linkedin_url"),
    vertical: text("vertical"),
    companySize: text("company_size"),
    // Bastian (go-live): country/region the company is based in (free text).
    location: text("location"),
    // Brand kit scraped from the company's website (logo/palette/fonts — see
    // modules/brand-kit). One JSONB blob because Arctic consumes it whole to
    // co-brand meetings; brandKitAt is the scrape timestamp (null = never).
    brandKit: jsonb("brand_kit"),
    brandKitAt: timestamp("brand_kit_at", { withTimezone: true }),
    accountOwnerId: text("account_owner_id").references(() => users.id, {
      onDelete: "set null",
    }),
    // Which partner introduced this organisation (referral scheme). Plain text —
    // the FK + ON DELETE RESTRICT live in the migration to avoid a partners↔crm
    // import cycle (mirrors partner_leads.converted_partner_id).
    partnerId: text("partner_id"),
    primaryContactId: text("primary_contact_id").references((): AnyPgColumn => contacts.id, { onDelete: "set null" }),
    decisionMakerId: text("decision_maker_id").references((): AnyPgColumn => contacts.id, { onDelete: "set null" }),
    // A test record, flagged by an admin (migration 0091): left out of every
    // number, with everything under it (see modules/test-records).
    isTest: boolean("is_test").notNull().default(false),
    // Custom field values, keyed by each field's key (migration 0116;
    // modules/custom-fields). Always an object; {} is no values.
    customFields: jsonb("custom_fields").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("companies_normalized_name_idx").on(t.normalizedName),
    index("companies_partner_idx").on(t.partnerId),
    // GIN trigram index on normalized_name (layer-3 fuzzy match) lives in the
    // migration — drizzle can't express `gin (… gin_trgm_ops)`.
  ],
);

/**
 * Curated company-name equivalences (dedup layer 4). `alias` is a normalized
 * company-name string that should resolve to `companyId`, in either direction —
 * the escape hatch for cases the acronym/trigram layers get wrong.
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

/**
 * A tiny key/value store for values that must be tunable WITHOUT a deploy (the
 * company-match trigram threshold). Not a settings framework — one row per live
 * knob, read at query time.
 */
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by").references(() => users.id, {
    onDelete: "set null",
  }),
});

/**
 * What a lead source or company size slug cannot say on its own (Settings →
 * Picklists; Corwin): its label, its colour, whether it is the default,
 * and when it was archived. The settings `lead_sources` / `company_sizes` stay
 * the ordered active list; a value with no row reads as it always did
 * (`modules/settings/picklists.ts`, migration 0115). The table still has 0141's
 * `cumulative` column, unused since 0142 and left undeclared here; a later
 * migration drops it once no deployed image reads it.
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
    /** A company size band's lowest headcount (0202, PLAT-16): what an enrichment maps a headcount by. Null elsewhere. */
    minHeadcount: integer("min_headcount"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.list, t.value] }),
    // One default a list, enforced by the database, as price_lists_one_default is.
    uniqueIndex("picklist_options_one_default").on(t.list).where(sql`${t.isDefault}`),
  ],
);

/**
 * Ordered option lists (Anselm, migration 0136): call outcomes,
 * disqualify reasons, lost reasons and (0143) the lead stages as rows an admin
 * reorders, renames, adds to and archives where the picker is
 * (`modules/settings/option-lists.ts`).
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
     * What the option does that a rule reads (migration 0142), as
     * a stage's role does: one of the list's `OPTION_ROLES`, else null. A
     * decision topic's `cumulative`, and (migration 0143) a lead stage's role,
     * which the rules ask instead of its key.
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
 * Custom fields (migration 0116; Corwin): an admin's own fields on leads,
 * contacts, companies and opportunities, and since 0200 on partners and
 * partnership leads (PART-09), defined as rows. A record keeps its
 * values in its `custom_fields` object under each field's `key`, which never
 * changes; `options` is a select's [{value, label, tone, archived}] in order.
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
    // `phone` is the primary MOBILE line — normalized_phone drives dedup +
    // call attribution. hqPhone/directPhone are display-only (HQ is a shared
    // switchboard, so it must not feed identity matching).
    phone: text("phone"),
    normalizedPhone: text("normalized_phone"),
    hqPhone: text("phone_hq"),
    directPhone: text("phone_direct"),
    // Do-Not-Call hard flag — a durable field any dialer must honour (Bastian,
    // 2026-08-12). Enrichment sets it from Lusha's DNC signal; reps can toggle it.
    doNotCall: boolean("do_not_call").notNull().default(false),
    // The email counterpart of `doNotCall`: set when the recipient uses the
    // List-Unsubscribe header or the footer link. Honoured by
    // `queueTemplateEmail` before a message is ever written, so an opt-out
    // takes effect even for a sequence that is already enrolled.
    emailUnsubscribedAt: timestamp("email_unsubscribed_at", {
      withTimezone: true,
    }),
    jobTitle: text("job_title"),
    linkedinUrl: text("linkedin_url"),
    // Bastian #5: qualification fields shared with leads (carry across on convert).
    leadSource: text("lead_source"),
    vertical: text("vertical"),
    companySize: text("company_size"),
    // Bastian (go-live): country/region the contact is based in (free text).
    location: text("location"),
    // Which partner introduced this person (referral scheme). Plain text — FK +
    // ON DELETE RESTRICT in the migration (see companies.partnerId).
    partnerId: text("partner_id"),
    // A key of the `language` option list (PLAT-15, migration 0205), held to it by a foreign key.
    preferredLanguage: text("preferred_language").notNull().default("en"),
    source: contactSource("source").notNull().default("manual"),
    sourceDetail: text("source_detail"),
    notes: text("notes"),
    avatarUrl: text("avatar_url"),
    avatarSource: jsonb("avatar_source").$type<{ pageUrl: string; imageUrl: string; matchedName: string; method: string }>(),
    avatarCheckedAt: timestamp("avatar_checked_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    // Custom field values, keyed by each field's key (migration 0116;
    // modules/custom-fields). Always an object; {} is no values.
    customFields: jsonb("custom_fields").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("contacts_normalized_email_uq").on(t.normalizedEmail).where(sqlNotNull(t.normalizedEmail)),
    uniqueIndex("contacts_normalized_phone_uq").on(t.normalizedPhone).where(sqlNotNull(t.normalizedPhone)),
    index("contacts_company_idx").on(t.companyId),
    index("contacts_source_idx").on(t.source),
    index("contacts_partner_idx").on(t.partnerId),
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
    // Archived (Corwin): out of every list of choices, kept for history.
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
    // Fixed weighted-pipeline probability (0-100), brief §5. Nullable = no weight
    // set (contributes 0 to the standard weighted forecast). Distinct from any AI
    // probability, which is stored per-deal and never overwrites this.
    probability: integer("probability"),
    pulseHandoffTrigger: boolean("pulse_handoff_trigger").notNull().default(false),
    // What the stage is for, which every rule reads instead of its name (Anselm,
    // migration 0137): one of STAGE_ROLES (modules/pipelines/roles.ts),
    // or null for an open stage no rule asks about. Won and lost are the flags.
    role: text("role").$type<StageRole>(),
    // The partner portal shows this stage's own name rather than its word for
    // the stage's rung; false only for a stage still carrying its seeded name.
    showsOwnName: boolean("shows_own_name").notNull().default(true),
    // Its chip's hue (Corwin): one of HUES in common/tones.ts. Null is
    // the hue of its place in the pipeline (stageHues), as before.
    color: text("color").$type<Hue>(),
    // Days open in this stage before the board calls a deal stuck. Null is the team's deal_stuck_days.
    rottingDays: integer("rotting_days"),
    // The won stage: a win needs a company (DEAL-16, migration 0197). On for every won stage before it, off for a new one.
    needsCompany: boolean("needs_company").notNull().default(false),
    // Archived with its open deals moved elsewhere (archiveStage): out of every
    // list of choices, kept so history and reports still resolve.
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
    // Which partner is credited for this opportunity (referral scheme) — the only
    // attribution column that later carries a percentage. Inherited on convert
    // from the lead/contact/company. Plain text; FK + RESTRICT in the migration.
    partnerId: text("partner_id"),
    // Set when convert-time inheritance found disagreeing partner sources; the
    // lead's partner wins and this flags the deal until a human confirms.
    partnerAttributionConflict: boolean("partner_attribution_conflict").notNull().default(false),
    // The partner's agreed carve-out of the commission pool (referral
    // scheme). numeric/string, from 0 up to the pool. Binding only once
    // confirmed; the sales residual (pool minus partner_pct) is derived,
    // never stored.
    partnerPct: numeric("partner_pct", { precision: 5, scale: 2 }).notNull().default("0"),
    partnerPctConfirmedAt: timestamp("partner_pct_confirmed_at", {
      withTimezone: true,
    }),
    partnerPctConfirmedBy: text("partner_pct_confirmed_by").references(() => users.id, {
      onDelete: "set null",
    }),
    // The date Codefox first collected revenue from this referred client. The
    // referral partner's commission is capped 12 months from here (Bastian #1/#7);
    // the end date is derived, never stored. Human-entered — this is a visible
    // window, not an owed-calculator (collections stay Phase 2).
    referralRevenueStartedOn: date("referral_revenue_started_on"),
    // Bastian (go-live): country/region the opportunity is based in (free text).
    location: text("location"),
    title: text("title").notNull(),
    valueCentimes: bigint("value_centimes", { mode: "bigint" }),
    currency: text("currency").notNull().default("USD"),
    expectedClose: date("expected_close"),
    status: dealStatus("status").notNull().default("open"),
    lostReason: text("lost_reason"),
    // Bastian's Win-Back Hub (#4): qualitative loss context captured on a
    // closed-lost opportunity for later warm re-prospecting. All nullable.
    detailedExplanation: text("detailed_explanation"),
    objections: text("objections"),
    competitor: text("competitor"),
    previousProposal: text("previous_proposal"),
    whatWouldChange: text("what_would_change"),
    suggestedWinbackDate: date("suggested_winback_date"),
    wonAt: timestamp("won_at", { withTimezone: true }),
    lostAt: timestamp("lost_at", { withTimezone: true }),
    // Fennec → Pulse handoff: when this deal went closed-won, the worker POSTs
    // it to Pulse which provisions the delivery org, then records the resulting
    // Pulse organisation id here. Set → handed off (don't re-emit, show the link).
    pulseHandoffAt: timestamp("pulse_handoff_at", { withTimezone: true }),
    // Frozen when qualification is queued. This is the stable Fennec company
    // identity sent to Pulse, distinct from Pulse's returned company id below.
    pulseFennecCompanyId: text("pulse_fennec_company_id"),
    pulseCompanyId: text("pulse_company_id"),
    pulseDiscoveryChannelId: text("pulse_discovery_channel_id"),
    pulseQualifiedAt: timestamp("pulse_qualified_at", { withTimezone: true }),
    agreedStartAt: timestamp("agreed_start_at", { withTimezone: true }),
    // Play 18: when the deal's SOW came back signed in Corsac, by Corsac's clock,
    // and which document it was. Written once, by whichever of the webhook or
    // the nightly paper sync sees it first (migration 0082).
    sowSignedAt: timestamp("sow_signed_at", { withTimezone: true }),
    sowCorsacDocumentId: text("sow_corsac_document_id"),
    stageEnteredAt: timestamp("stage_entered_at", { withTimezone: true }).notNull().defaultNow(),
    // Worker-computed deal-health columns (nightly job)
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }),
    idleDays: integer("idle_days").notNull().default(0),
    warmthScore: integer("warmth_score").notNull().default(50),
    // A test record, flagged by an admin (migration 0091). Its company's flag
    // counts too, at read time (see modules/test-records).
    isTest: boolean("is_test").notNull().default(false),
    // Custom field values, keyed by each field's key (migration 0116;
    // modules/custom-fields). Always an object; {} is no values.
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

// Bastian's Proposals (#10): a proposal record attached to an Opportunity —
// either an uploaded file, a metadata-only record, or both. `stored_name` is the
// generated on-disk filename (never the user's); `file_name` is the original for
// display/download only. No filesystem path is ever built from user input. Money
// is bigint centimes. FK cascade removes proposals when the deal is deleted.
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
    // Quote columns (0075). A proposal with lines is a quote we built; one
    // without is a document somebody uploaded. `quoteNo` is the customer-facing
    // reference and is per deal, not global — "quote 1" and "quote 2" on this
    // opportunity — so it is NULL for the uploaded ones.
    quoteNo: integer("quote_no"),
    /** Printed before `quoteNo`, stamped when the quote is made (quote_numbering, 0198), so a
     *  changed prefix numbers new quotes only and an old one prints as it was sent. */
    quotePrefix: text("quote_prefix").notNull().default(""),
    /** Which list the lines were taken from. Provenance only — the lines carry
     *  their own prices, so retiring the list cannot reprice a sent quote. */
    priceListId: text("price_list_id").references(() => priceLists.id, { onDelete: "set null" }),
    /** The overall discount, on top of whatever each line already carries. */
    discountPct: numeric("discount_pct", { precision: 5, scale: 2 }).notNull().default("0"),
    /** The tax rate this quote was offered at, stamped when it was created —
     *  never read live, or raising the rate rewrites every quote already sent. */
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
    // Enriched-activity fields
    participants: jsonb("participants").$type<string[]>(),
    durationMinutes: integer("duration_minutes"),
    outcomeSummary: text("outcome_summary"),
    // Full transcript for transcribed activities (arctic meetings). TOAST-stored,
    // so it never bloats a timeline read that doesn't select it. Null otherwise.
    transcript: text("transcript"),
    followUpTaskId: text("follow_up_task_id"),
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("activities_subject_idx").on(t.subjectType, t.subjectId, t.occurredAt),
    // Backs the leads list's last-contacted read (max(occurred_at) per contact).
    // Its contact_id prefix also serves the contact_id-only lookups the old
    // single-column index did, so that one is gone.
    index("activities_contact_occurred_idx").on(t.contactId, t.occurredAt.desc()),
    // Backs the board's latest-activity-per-deal read (DISTINCT ON (deal_id)
    // ORDER BY deal_id, occurred_at DESC). Its deal_id prefix also serves the
    // deal_id-only lookups the old single-column index did, so that one is gone.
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
    // Partner-subject tasks. The FK + cascade to partners is declared in SQL
    // (migration 0056), not here, to avoid a crm↔partners import cycle.
    partnerId: text("partner_id"),
    // The missed inbound call this task is chasing (play C1). The FK + cascade
    // to calls is declared in SQL (migration 0076), not here, for the same
    // reason partnerId is: calls imports from crm, so pointing back would be a
    // cycle. Null on every other task.
    callId: text("call_id"),
    ownerId: text("owner_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    dueAt: timestamp("due_at", { withTimezone: true }),
    // 'call' | 'email' outreach type the human picks when logging a task; null
    // for system-created tasks (SLA, automations, capture follow-ups).
    kind: text("kind"),
    slaKind: text("sla_kind"), // 'first_response' | null
    escalatedAt: timestamp("escalated_at", { withTimezone: true }),
    // Reminder windows already pushed for this task ('due_1h','due_15m',
    // 'due_now'), so the worker scan fires each exactly once.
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
    // Play 18: one kickoff per won deal, whatever re-runs (migration 0084).
    uniqueIndex("tasks_one_kickoff_per_deal").on(t.dealId).where(sql`${t.slaKind} = 'kickoff'`),
  ],
);

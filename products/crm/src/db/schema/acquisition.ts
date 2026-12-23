import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import { brands, companies, deals, pipelines, tasks } from "./crm";
import { leads } from "./leads";
import {
  acquisitionIdentityConfidence,
  acquisitionProspectStatus,
  acquisitionRunStatus,
  acquisitionSourceType,
} from "./enums";

interface AcquisitionSignalConcept {
  key: string;
  label: string;
  terms: readonly string[];
  maximumPoints: number;
  negative?: boolean;
}

interface AcquisitionSignalPack {
  key: string;
  label: string;
  description: string;
  family: "account_fit" | "pain_intent" | "timing_momentum" | "technical_fit" | "engagement" | "eligibility";
  searchesJobs?: boolean;
  concepts: readonly AcquisitionSignalConcept[];
}

export interface AcquisitionScoreWeights {
  campaignFit: number;
  automationPain: number;
  hiringIntensity: number;
  recency: number;
  identityQuality: number;
}

export interface AcquisitionScoreExplanation {
  components: AcquisitionScoreWeights;
  matchedRules: string[];
  excludedRules: string[];
  evidenceCount: number;
  newestEvidenceAt: string | null;
  identityReason: string;
}

export interface AcquisitionCampaignSnapshot {
  contractVersion: number;
  campaignId: string;
  name: string;
  sectorKey?: string | null;
  sourceType: "linkedin_jobs";
  searchTerms: string[];
  locations: string[];
  requiredSignals: string[];
  excludedTerms: string[];
  painCategories: string[];
  recencyHours: number;
  perQueryLimit: number;
  dryRun: boolean;
}

type AcquisitionEligibilityStatus = "unknown" | "eligible" | "ineligible";
type AcquisitionIdentityGateStatus = "unknown" | "passed" | "review" | "blocked";
type AcquisitionFreshnessStatus = "unknown" | "current" | "aging" | "stale";

export interface AcquisitionV2Config {
  market: {
    countries: string[];
    regions: string[];
    salesLanguage: string;
    timezones: string[];
    minCompanySize: number;
    maxCompanySize: number;
    segment: "core" | "adjacent";
  };
  icp: {
    companyTypes: string[];
    productStages: string[];
    businessModels: string[];
    buyerPersonas: string[];
    fundingSignals: string[];
    technicalCompatibility: string[];
    budgetIndicators: string[];
    procurementExclusions: string[];
  };
  signalPacks: AcquisitionSignalPack[];
  sources: Array<{
    sourceType: string;
    enabled: boolean;
    perRunRequestLimit: number;
    dailyRequestLimit: number;
  }>;
  eligibility: {
    requiredGroups: string[][];
    anyGroups: string[][];
    excludedGroups: string[][];
    minimumIdentityConfidence: "corroborated" | "strong";
    maximumEvidenceAgeDays: number;
  };
  scoring: {
    version: number;
    weights: {
      accountFit: number;
      painIntent: number;
      timingMomentum: number;
      technicalFit: number;
      engagement: number;
    };
  };
  decision: {
    readyThreshold: number;
    reviewThreshold: number;
    dailyCap: number;
    reviewSampleRate: number;
    dryRun: boolean;
  };
}

const defaultWeights: AcquisitionScoreWeights = {
  campaignFit: 30,
  automationPain: 25,
  hiringIntensity: 20,
  recency: 15,
  identityQuality: 10,
};

export const acquisitionCampaigns = pgTable(
  "acquisition_campaigns",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    brandId: text("brand_id")
      .notNull()
      .references(() => brands.id),
    targetPipelineId: text("target_pipeline_id")
      .notNull()
      .references(() => pipelines.id),
    defaultOwnerId: text("default_owner_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** What an accepted prospect becomes once a person is named (0203): a lead, or an opportunity. */
    acceptAs: text("accept_as").$type<"lead" | "deal">().notNull().default("lead"),
    sourceType: acquisitionSourceType("source_type").notNull().default("linkedin_jobs"),
    modelVersion: integer("model_version").notNull().default(1),
    currentRevisionId: text("current_revision_id"),
    legacy: boolean("legacy").notNull().default(true),
    sectorKey: text("sector_key"),
    searchTerms: jsonb("search_terms").$type<string[]>().notNull().default([]),
    locations: jsonb("locations").$type<string[]>().notNull().default([]),
    requiredSignals: jsonb("required_signals").$type<string[]>().notNull().default([]),
    excludedTerms: jsonb("excluded_terms").$type<string[]>().notNull().default([]),
    painCategories: jsonb("pain_categories").$type<string[]>().notNull().default([]),
    recencyHours: integer("recency_hours").notNull().default(168),
    perQueryLimit: integer("per_query_limit").notNull().default(25),
    cadenceMinutes: integer("cadence_minutes").notNull().default(360),
    dailyCap: integer("daily_cap").notNull().default(10),
    scoreWeights: jsonb("score_weights")
      .$type<AcquisitionScoreWeights>()
      .notNull()
      .default(defaultWeights),
    readyThreshold: integer("ready_threshold").notNull().default(70),
    reviewThreshold: integer("review_threshold").notNull().default(45),
    enabled: boolean("enabled").notNull().default(false),
    dryRun: boolean("dry_run").notNull().default(true),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("acquisition_campaigns_due_idx").on(t.enabled, t.nextRunAt),
    index("acquisition_campaigns_brand_idx").on(t.brandId),
    index("acquisition_campaigns_pipeline_idx").on(t.targetPipelineId),
    check("acquisition_campaigns_recency_ck", sql`${t.recencyHours} BETWEEN 1 AND 720`),
    check("acquisition_campaigns_query_limit_ck", sql`${t.perQueryLimit} BETWEEN 1 AND 50`),
    check("acquisition_campaigns_cadence_ck", sql`${t.cadenceMinutes} >= 30`),
    check("acquisition_campaigns_daily_cap_ck", sql`${t.dailyCap} BETWEEN 10 AND 25`),
    check(
      "acquisition_campaigns_sector_key_ck",
      sql`${t.sectorKey} IS NULL OR ${t.sectorKey} IN ('construction_btp', 'retail_distribution', 'industrial_production', 'transport_logistics', 'hospitality_food_service', 'real_estate', 'healthcare', 'professional_admin_services', 'technology_software_digital', 'banking_finance_insurance', 'education_training', 'energy_oil_gas_utilities', 'agriculture_agrifood', 'automotive_maintenance', 'telecommunications', 'security_cleaning_facility', 'marketing_communications_ecommerce', 'consulting_legal_specialized', 'textile_apparel', 'beauty_personal_care', 'environment_waste_water', 'public_sector', 'media_creative', 'import_export_international_trade')`,
    ),
    check(
      "acquisition_campaigns_thresholds_ck",
      sql`${t.reviewThreshold} BETWEEN 0 AND 100 AND ${t.readyThreshold} BETWEEN 0 AND 100 AND ${t.reviewThreshold} < ${t.readyThreshold}`,
    ),
  ],
);

export const acquisitionCampaignRevisions = pgTable(
  "acquisition_campaign_revisions",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => acquisitionCampaigns.id, { onDelete: "cascade" }),
    revisionNumber: integer("revision_number").notNull(),
    modelVersion: integer("model_version").notNull(),
    sourceConfiguration: jsonb("source_configuration").$type<Record<string, unknown>>().notNull().default({}),
    marketPolicy: jsonb("market_policy").$type<Record<string, unknown>>().notNull().default({}),
    icpProfile: jsonb("icp_profile").$type<Record<string, unknown>>().notNull().default({}),
    /** The campaign's signal packs at this revision, whole (0191). */
    signalPacks: jsonb("signal_packs").$type<AcquisitionSignalPack[]>().notNull().default([]),
    eligibilityPolicy: jsonb("eligibility_policy").$type<Record<string, unknown>>().notNull().default({}),
    scoringPolicy: jsonb("scoring_policy").$type<Record<string, unknown>>().notNull().default({}),
    decisionPolicy: jsonb("decision_policy").$type<Record<string, unknown>>().notNull().default({}),
    policyComplete: boolean("policy_complete").notNull().default(true),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("acquisition_campaign_revisions_campaign_number_uq").on(t.campaignId, t.revisionNumber),
    index("acquisition_campaign_revisions_campaign_idx").on(t.campaignId, t.createdAt),
  ],
);

export const acquisitionSourcePolicies = pgTable("acquisition_source_policies", {
  sourceType: text("source_type").primaryKey(),
  displayName: text("display_name").notNull(),
  contractVersion: integer("contract_version").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  termsUrl: text("terms_url"),
  collectionMethod: text("collection_method").notNull(),
  retentionDays: integer("retention_days").notNull().default(180),
  perRunRequestLimit: integer("per_run_request_limit").notNull().default(100),
  dailyRequestLimit: integer("daily_request_limit").notNull().default(1000),
  respectsRobots: boolean("respects_robots").notNull().default(true),
  configuration: jsonb("configuration").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const acquisitionSourceStates = pgTable("acquisition_source_states", {
  sourceType: text("source_type")
    .primaryKey()
    .references(() => acquisitionSourcePolicies.sourceType),
  healthStatus: text("health_status").notNull().default("healthy"),
  cooldownUntil: timestamp("cooldown_until", { withTimezone: true }),
  lastError: text("last_error"),
  requestCountDay: date("request_count_day"),
  dailyRequestCount: integer("daily_request_count").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const acquisitionRuns = pgTable(
  "acquisition_runs",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => acquisitionCampaigns.id),
    campaignSnapshot: jsonb("campaign_snapshot")
      .$type<AcquisitionCampaignSnapshot>()
      .notNull(),
    campaignRevisionId: text("campaign_revision_id").references(() => acquisitionCampaignRevisions.id),
    status: acquisitionRunStatus("status").notNull().default("running"),
    workerId: text("worker_id").notNull(),
    leaseRequestKey: text("lease_request_key").notNull().unique(),
    leaseTokenHash: text("lease_token_hash").notNull(),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }).notNull(),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }).notNull(),
    heartbeatSequence: integer("heartbeat_sequence").notNull().default(-1),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    cooldownUntil: timestamp("cooldown_until", { withTimezone: true }),
    queryCount: integer("query_count").notNull().default(0),
    fetchedCount: integer("fetched_count").notNull().default(0),
    deliveredCount: integer("delivered_count").notNull().default(0),
    insertedCount: integer("inserted_count").notNull().default(0),
    updatedCount: integer("updated_count").notNull().default(0),
    duplicateCount: integer("duplicate_count").notNull().default(0),
    invalidCount: integer("invalid_count").notNull().default(0),
    failedCount: integer("failed_count").notNull().default(0),
    deliveryState: text("delivery_state").notNull().default("collecting"),
    expectedBatchCount: integer("expected_batch_count"),
    acknowledgedBatchCount: integer("acknowledged_batch_count").notNull().default(0),
    estimatedRequestCount: integer("estimated_request_count").notNull().default(0),
    actualRequestCount: integer("actual_request_count").notNull().default(0),
    workerVersion: text("worker_version"),
    spoolDepth: integer("spool_depth").notNull().default(0),
    oldestSpoolAgeSeconds: integer("oldest_spool_age_seconds").notNull().default(0),
    reconciledLate: boolean("reconciled_late").notNull().default(false),
    errorCode: text("error_code"),
    errorSummary: text("error_summary"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("acquisition_runs_campaign_started_idx").on(t.campaignId, t.startedAt),
    index("acquisition_runs_status_lease_idx").on(t.status, t.leaseExpiresAt),
    uniqueIndex("acquisition_runs_active_campaign_uq")
      .on(t.campaignId)
      .where(sql`${t.status} = 'running'`),
    uniqueIndex("acquisition_runs_single_active_uq")
      .on(t.status)
      .where(sql`${t.status} = 'running'`),
  ],
);

export const acquisitionIngestionBatches = pgTable(
  "acquisition_ingestion_batches",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => acquisitionRuns.id, { onDelete: "cascade" }),
    sequence: integer("sequence").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    payloadHash: text("payload_hash").notNull(),
    insertedCount: integer("inserted_count").notNull().default(0),
    updatedCount: integer("updated_count").notNull().default(0),
    duplicateCount: integer("duplicate_count").notNull().default(0),
    invalidCount: integer("invalid_count").notNull().default(0),
    errors: jsonb("errors").$type<Array<{ index: number; code: string }>>().notNull().default([]),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("acquisition_batches_run_sequence_uq").on(t.runId, t.sequence)],
);

export const acquisitionSourceItems = pgTable(
  "acquisition_source_items",
  {
    id: text("id").primaryKey(),
    sourceType: text("source_type")
      .notNull()
      .references(() => acquisitionSourcePolicies.sourceType),
    externalId: text("external_id").notNull(),
    canonicalUrl: text("canonical_url").notNull(),
    currentRevisionId: text("current_revision_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("acquisition_source_items_source_external_uq").on(t.sourceType, t.externalId),
    index("acquisition_source_items_current_revision_idx").on(t.currentRevisionId),
  ],
);

export const acquisitionObservationRevisions = pgTable(
  "acquisition_observation_revisions",
  {
    id: text("id").primaryKey(),
    sourceItemId: text("source_item_id")
      .notNull()
      .references(() => acquisitionSourceItems.id, { onDelete: "cascade" }),
    revisionNumber: integer("revision_number").notNull(),
    payloadHash: text("payload_hash").notNull(),
    normalizedPayload: jsonb("normalized_payload").$type<Record<string, unknown>>().notNull(),
    sourcePublishedAt: timestamp("source_published_at", { withTimezone: true }),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    language: text("language"),
    geography: jsonb("geography").$type<Record<string, unknown> | null>(),
    queryProvenance: jsonb("query_provenance").$type<Array<Record<string, unknown>>>().notNull().default([]),
    rawPayloadHash: text("raw_payload_hash"),
    migratedFromObservationId: text("migrated_from_observation_id").references(
      () => acquisitionSourceObservations.id,
      { onDelete: "set null" },
    ),
  },
  (t) => [
    uniqueIndex("acquisition_observation_revisions_item_number_uq").on(t.sourceItemId, t.revisionNumber),
    uniqueIndex("acquisition_observation_revisions_item_hash_uq").on(t.sourceItemId, t.payloadHash),
    index("acquisition_observation_revisions_published_idx").on(t.sourcePublishedAt),
  ],
);

export const acquisitionRunObservationRevisions = pgTable(
  "acquisition_run_observation_revisions",
  {
    runId: text("run_id")
      .notNull()
      .references(() => acquisitionRuns.id, { onDelete: "cascade" }),
    revisionId: text("revision_id")
      .notNull()
      .references(() => acquisitionObservationRevisions.id),
    batchId: text("batch_id").references(() => acquisitionIngestionBatches.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.revisionId] }),
    index("acquisition_run_observation_revisions_revision_idx").on(t.revisionId),
  ],
);

export const acquisitionSourceObservations = pgTable(
  "acquisition_source_observations",
  {
    id: text("id").primaryKey(),
    sourceType: acquisitionSourceType("source_type").notNull(),
    externalId: text("external_id").notNull(),
    jobUrl: text("job_url").notNull(),
    jobTitle: text("job_title").notNull(),
    companyName: text("company_name").notNull(),
    normalizedCompanyName: text("normalized_company_name").notNull(),
    companyUrl: text("company_url"),
    sourceCompanyId: text("source_company_id"),
    location: text("location").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    isRemote: boolean("is_remote"),
    jobType: text("job_type"),
    descriptionExcerpt: text("description_excerpt"),
    contractVersion: integer("contract_version").notNull(),
    metadata: jsonb("metadata").$type<Record<string, string | number | boolean | null>>(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("acquisition_observations_source_external_uq").on(t.sourceType, t.externalId),
    index("acquisition_observations_company_idx").on(t.normalizedCompanyName),
    index("acquisition_observations_published_idx").on(t.publishedAt),
  ],
);

export const acquisitionRunObservations = pgTable(
  "acquisition_run_observations",
  {
    runId: text("run_id")
      .notNull()
      .references(() => acquisitionRuns.id, { onDelete: "cascade" }),
    observationId: text("observation_id")
      .notNull()
      .references(() => acquisitionSourceObservations.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.observationId] })],
);

export const acquisitionProspectCompanies = pgTable(
  "acquisition_prospect_companies",
  {
    id: text("id").primaryKey(),
    displayName: text("display_name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    verifiedDomain: text("verified_domain"),
    linkedinCompanyUrl: text("linkedin_company_url"),
    sourceCompanyId: text("source_company_id"),
    identityKey: text("identity_key").notNull().unique(),
    identityConfidence: acquisitionIdentityConfidence("identity_confidence")
      .notNull()
      .default("provisional"),
    primaryLocation: text("primary_location"),
    companyId: text("company_id").references(() => companies.id, { onDelete: "set null" }),
    firstObservedAt: timestamp("first_observed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastObservedAt: timestamp("last_observed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("acquisition_prospect_companies_name_idx").on(t.normalizedName),
    index("acquisition_prospect_companies_company_idx").on(t.companyId),
    uniqueIndex("acquisition_prospect_companies_source_id_uq")
      .on(t.sourceCompanyId)
      .where(sql`${t.sourceCompanyId} IS NOT NULL`),
    uniqueIndex("acquisition_prospect_companies_domain_uq")
      .on(t.verifiedDomain)
      .where(sql`${t.verifiedDomain} IS NOT NULL`),
    uniqueIndex("acquisition_prospect_companies_linkedin_url_uq")
      .on(t.linkedinCompanyUrl)
      .where(sql`${t.linkedinCompanyUrl} IS NOT NULL`),
  ],
);

export const acquisitionIdentityClaims = pgTable(
  "acquisition_identity_claims",
  {
    id: text("id").primaryKey(),
    prospectCompanyId: text("prospect_company_id")
      .notNull()
      .references(() => acquisitionProspectCompanies.id, { onDelete: "cascade" }),
    claimType: text("claim_type").notNull(),
    normalizedValue: text("normalized_value").notNull(),
    confidence: text("confidence").notNull(),
    revisionId: text("revision_id").references(() => acquisitionObservationRevisions.id, { onDelete: "set null" }),
    active: boolean("active").notNull().default(true),
    manuallyVerified: boolean("manually_verified").notNull().default(false),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("acquisition_identity_claims_unique_active_uq")
      .on(t.prospectCompanyId, t.claimType, t.normalizedValue)
      .where(sql`${t.active} = true`),
    index("acquisition_identity_claims_lookup_idx").on(t.claimType, t.normalizedValue),
  ],
);

export const acquisitionCampaignProspects = pgTable(
  "acquisition_campaign_prospects",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => acquisitionCampaigns.id),
    prospectCompanyId: text("prospect_company_id")
      .notNull()
      .references(() => acquisitionProspectCompanies.id),
    status: acquisitionProspectStatus("status").notNull().default("needs_review"),
    score: integer("score").notNull().default(0),
    eligibilityStatus: text("eligibility_status").$type<AcquisitionEligibilityStatus>().notNull().default("unknown"),
    identityGateStatus: text("identity_gate_status").$type<AcquisitionIdentityGateStatus>().notNull().default("unknown"),
    commercialPriority: integer("commercial_priority").notNull().default(0),
    freshnessStatus: text("freshness_status").$type<AcquisitionFreshnessStatus>().notNull().default("unknown"),
    scorePolicyVersion: integer("score_policy_version").notNull().default(1),
    scoredCampaignRevisionId: text("scored_campaign_revision_id").references(() => acquisitionCampaignRevisions.id),
    scoreExpiresAt: timestamp("score_expires_at", { withTimezone: true }),
    dispositionReason: text("disposition_reason"),
    campaignFitScore: integer("campaign_fit_score").notNull().default(0),
    automationPainScore: integer("automation_pain_score").notNull().default(0),
    hiringIntensityScore: integer("hiring_intensity_score").notNull().default(0),
    recencyScore: integer("recency_score").notNull().default(0),
    identityQualityScore: integer("identity_quality_score").notNull().default(0),
    matchedTerms: jsonb("matched_terms").$type<string[]>().notNull().default([]),
    excludedTerms: jsonb("excluded_terms").$type<string[]>().notNull().default([]),
    scoreExplanation: jsonb("score_explanation").$type<AcquisitionScoreExplanation>(),
    ownerId: text("owner_id").references(() => users.id, { onDelete: "set null" }),
    acceptedCompanyId: text("accepted_company_id").references(() => companies.id, {
      onDelete: "set null",
    }),
    contactFindingTaskId: text("contact_finding_task_id").references(() => tasks.id, {
      onDelete: "set null",
    }),
    convertedDealId: text("converted_deal_id").references(() => deals.id, {
      onDelete: "set null",
    }),
    /** The lead it became, on a campaign whose prospects become leads (0203). */
    convertedLeadId: text("converted_lead_id").references(() => leads.id, {
      onDelete: "set null",
    }),
    reviewNotes: text("review_notes"),
    decisionActorId: text("decision_actor_id").references(() => users.id, {
      onDelete: "set null",
    }),
    firstQualifiedAt: timestamp("first_qualified_at", { withTimezone: true }),
    lastScoredAt: timestamp("last_scored_at", { withTimezone: true }),
    surfacedAt: timestamp("surfaced_at", { withTimezone: true }),
    firstSurfacedAt: timestamp("first_surfaced_at", { withTimezone: true }),
    lastSurfacedAt: timestamp("last_surfaced_at", { withTimezone: true }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    convertedAt: timestamp("converted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("acquisition_campaign_prospects_campaign_company_uq").on(
      t.campaignId,
      t.prospectCompanyId,
    ),
    index("acquisition_campaign_prospects_inbox_idx").on(t.campaignId, t.status, t.score),
    index("acquisition_campaign_prospects_owner_idx").on(t.ownerId, t.status),
    index("acquisition_campaign_prospects_score_expiry_idx").on(t.scoreExpiresAt),
    check("acquisition_campaign_prospects_score_ck", sql`${t.score} BETWEEN 0 AND 100`),
  ],
);

export const acquisitionProspectEvidenceRevisions = pgTable(
  "acquisition_prospect_evidence_revisions",
  {
    campaignProspectId: text("campaign_prospect_id")
      .notNull()
      .references(() => acquisitionCampaignProspects.id, { onDelete: "cascade" }),
    revisionId: text("revision_id")
      .notNull()
      .references(() => acquisitionObservationRevisions.id),
    signalContributions: jsonb("signal_contributions").$type<Array<Record<string, unknown>>>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.campaignProspectId, t.revisionId] }),
    index("acquisition_prospect_evidence_revisions_revision_idx").on(t.revisionId),
  ],
);

export const acquisitionScoreEvaluations = pgTable(
  "acquisition_score_evaluations",
  {
    id: text("id").primaryKey(),
    campaignProspectId: text("campaign_prospect_id")
      .notNull()
      .references(() => acquisitionCampaignProspects.id, { onDelete: "cascade" }),
    campaignRevisionId: text("campaign_revision_id")
      .notNull()
      .references(() => acquisitionCampaignRevisions.id),
    policyVersion: integer("policy_version").notNull(),
    eligibilityStatus: text("eligibility_status").notNull(),
    identityConfidence: text("identity_confidence").notNull(),
    commercialPriority: integer("commercial_priority").notNull(),
    freshnessStatus: text("freshness_status").notNull(),
    contributions: jsonb("contributions").$type<Array<Record<string, unknown>>>().notNull().default([]),
    evidenceRevisionIds: jsonb("evidence_revision_ids").$type<string[]>().notNull().default([]),
    suggestedStatus: acquisitionProspectStatus("suggested_status").notNull(),
    evaluatedAt: timestamp("evaluated_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
  },
  (t) => [
    index("acquisition_score_evaluations_prospect_idx").on(t.campaignProspectId, t.evaluatedAt),
    index("acquisition_score_evaluations_revision_idx").on(t.campaignRevisionId, t.evaluatedAt),
  ],
);

export const acquisitionProspectDispositions = pgTable(
  "acquisition_prospect_dispositions",
  {
    id: text("id").primaryKey(),
    campaignProspectId: text("campaign_prospect_id")
      .notNull()
      .references(() => acquisitionCampaignProspects.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    notes: text("notes"),
    actorUserId: text("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    reversedBy: text("reversed_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("acquisition_prospect_dispositions_prospect_idx").on(t.campaignProspectId, t.createdAt)],
);

export const acquisitionHealthAlerts = pgTable("acquisition_health_alerts", {
  id: text("id").primaryKey(),
  alertKey: text("alert_key").notNull().unique(),
  campaignId: text("campaign_id").references(() => acquisitionCampaigns.id, { onDelete: "cascade" }),
  sourceType: text("source_type").references(() => acquisitionSourcePolicies.sourceType),
  threshold: integer("threshold"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const acquisitionProspectEvidence = pgTable(
  "acquisition_prospect_evidence",
  {
    campaignProspectId: text("campaign_prospect_id")
      .notNull()
      .references(() => acquisitionCampaignProspects.id, { onDelete: "cascade" }),
    observationId: text("observation_id")
      .notNull()
      .references(() => acquisitionSourceObservations.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.campaignProspectId, t.observationId] })],
);

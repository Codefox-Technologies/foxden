import { z } from "zod/v3";
import {
  ACQUISITION_SECTOR_KEYS,
  SIGNAL_PACK_FAMILIES,
  normalizeAcquisitionKeyword,
} from "./sectors";

export const ACQUISITION_CONTRACT_VERSION = 1;

const trimmedList = z
  .array(z.string())
  .transform((values) => [
    ...new Set(values.map(normalizeAcquisitionKeyword).filter(Boolean)),
  ])
  .pipe(
    z
      .array(z.string().max(120, "list_item_too_long"))
      .max(40, "list_too_many_items"),
  );

const acquisitionSectorKeySchema = z.enum(ACQUISITION_SECTOR_KEYS);

const acquisitionScoreWeightsSchema = z
  .object({
    campaignFit: z.number().int().min(0).max(100),
    automationPain: z.number().int().min(0).max(100),
    hiringIntensity: z.number().int().min(0).max(100),
    recency: z.number().int().min(0).max(100),
    identityQuality: z.number().int().min(0).max(100),
  })
  .refine(
    (weights) => Object.values(weights).reduce((sum, weight) => sum + weight, 0) === 100,
    "Score weights must total 100",
  );

export const acquisitionCampaignInputSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().max(2_000).optional().nullable(),
    brandId: z.string().min(1),
    targetPipelineId: z.string().min(1),
    defaultOwnerId: z.string().min(1).optional().nullable(),
    sourceType: z.literal("linkedin_jobs").default("linkedin_jobs"),
    sectorKey: acquisitionSectorKeySchema.nullable().default(null),
    searchTerms: trimmedList.default([]),
    locations: trimmedList.default([]),
    requiredSignals: trimmedList.default([]),
    excludedTerms: trimmedList.default([]),
    painCategories: trimmedList.default([]),
    recencyHours: z.number().int().min(1).max(720).default(168),
    perQueryLimit: z.number().int().min(1).max(50).default(25),
    cadenceMinutes: z.number().int().min(30).max(10_080).default(360),
    dailyCap: z.number().int().min(10).max(25).default(10),
    scoreWeights: acquisitionScoreWeightsSchema.default({
      campaignFit: 30,
      automationPain: 25,
      hiringIntensity: 20,
      recency: 15,
      identityQuality: 10,
    }),
    readyThreshold: z.number().int().min(1).max(100).default(70),
    reviewThreshold: z.number().int().min(0).max(99).default(45),
    enabled: z.boolean().default(false),
    dryRun: z.boolean().default(true),
  })
  .superRefine((campaign, context) => {
    if (campaign.reviewThreshold >= campaign.readyThreshold) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Review threshold must be lower than ready threshold",
        path: ["reviewThreshold"],
      });
    }
    if (campaign.searchTerms.length * campaign.locations.length > 40) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "query_budget_exceeded",
        path: ["searchTerms"],
      });
    }
    if (!campaign.enabled) return;
    if (campaign.searchTerms.length === 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "search_terms_required",
        path: ["searchTerms"],
      });
    }
    if (campaign.locations.length === 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "locations_required",
        path: ["locations"],
      });
    }
  });

export type AcquisitionCampaignInput = z.infer<typeof acquisitionCampaignInputSchema>;

const boundedStringList = z.array(z.string().trim().min(1).max(120)).max(40).default([]);
const sourceBudgetSchema = z.object({
  sourceType: z.enum(["linkedin_jobs", "crm_engagement"]),
  enabled: z.boolean().default(true),
  perRunRequestLimit: z.number().int().min(1).max(5_000),
  dailyRequestLimit: z.number().int().min(1).max(50_000),
}).refine((source) => source.dailyRequestLimit >= source.perRunRequestLimit, {
  message: "daily_budget_below_run_budget",
});

const packKey = z.string().regex(/^[a-z0-9][a-z0-9_]{0,59}$/, "A pack or concept key is lower-case letters, digits and underscores.");

const signalConceptSchema = z.object({
  key: packKey,
  label: z.string().trim().min(1, "Name every concept.").max(80),
  terms: z.array(z.string().trim().min(1).max(80)).min(1, "Give every concept at least one term.").max(40),
  maximumPoints: z.number().int().min(0).max(100),
  negative: z.boolean().optional(),
});

/** A campaign's signal pack, as the campaign form and set_campaign_signal_packs write it (PART-01). */
const signalPackSchema = z
  .object({
    key: packKey,
    label: z.string().trim().min(1, "Name every signal pack.").max(80),
    description: z.string().trim().max(300).default(""),
    family: z.enum(SIGNAL_PACK_FAMILIES),
    searchesJobs: z.boolean().optional(),
    concepts: z.array(signalConceptSchema).min(1, "Give every signal pack at least one concept.").max(12),
  })
  .refine((pack) => new Set(pack.concepts.map((c) => c.key)).size === pack.concepts.length, {
    message: "Two concepts in one pack share a key.",
  });

export const signalPacksSchema = z
  .array(signalPackSchema)
  .min(1, "Give the campaign at least one signal pack.")
  .max(20)
  .refine((packs) => new Set(packs.map((p) => p.key)).size === packs.length, { message: "Two signal packs share a key." });

export const acquisitionV2CampaignInputSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().max(2_000).optional().nullable(),
    brandId: z.string().min(1),
    targetPipelineId: z.string().min(1),
    defaultOwnerId: z.string().min(1).optional().nullable(),
    /** What an accepted prospect becomes (PART-16): a lead or an opportunity. Absent: a new campaign's is a lead, a saved one keeps its own. */
    acceptAs: z.enum(["lead", "deal"]).optional(),
    market: z.object({
      countries: boundedStringList,
      regions: boundedStringList,
      salesLanguage: z.string().trim().min(2).max(20).default("en"),
      timezones: boundedStringList,
      minCompanySize: z.number().int().min(1).max(10_000).default(1),
      maxCompanySize: z.number().int().min(1).max(10_000).default(20),
      segment: z.enum(["core", "adjacent"]).default("core"),
    }),
    icp: z.object({
      companyTypes: boundedStringList,
      productStages: boundedStringList,
      businessModels: boundedStringList,
      buyerPersonas: boundedStringList,
      fundingSignals: boundedStringList,
      technicalCompatibility: boundedStringList,
      budgetIndicators: boundedStringList,
      procurementExclusions: boundedStringList,
    }),
    signalPacks: signalPacksSchema,
    sources: z.array(sourceBudgetSchema).min(1).max(10),
    eligibility: z.object({
      requiredGroups: z.array(boundedStringList).max(20).default([]),
      anyGroups: z.array(boundedStringList).max(20).default([]),
      excludedGroups: z.array(boundedStringList).max(20).default([]),
      minimumIdentityConfidence: z.enum(["corroborated", "strong"]).default("corroborated"),
      maximumEvidenceAgeDays: z.number().int().min(1).max(365).default(30),
    }),
    scoring: z.object({
      version: z.literal(2).default(2),
      weights: z.object({
        accountFit: z.number().int().min(0).max(100).default(25),
        painIntent: z.number().int().min(0).max(100).default(30),
        timingMomentum: z.number().int().min(0).max(100).default(20),
        technicalFit: z.number().int().min(0).max(100).default(15),
        engagement: z.number().int().min(0).max(100).default(10),
      }),
    }),
    decision: z.object({
      readyThreshold: z.number().int().min(1).max(100).default(80),
      reviewThreshold: z.number().int().min(1).max(99).default(60),
      dailyCap: z.number().int().min(1).max(100).default(10),
      reviewSampleRate: z.number().min(0).max(1).default(0.1),
      dryRun: z.boolean().default(true),
    }),
    cadenceMinutes: z.number().int().min(30).max(10_080).default(360),
    enabled: z.boolean().default(false),
  })
  .superRefine((campaign, context) => {
    if (campaign.market.minCompanySize > campaign.market.maxCompanySize) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "invalid_company_size", path: ["market", "maxCompanySize"] });
    }
    if (campaign.decision.reviewThreshold >= campaign.decision.readyThreshold) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "invalid_thresholds", path: ["decision", "reviewThreshold"] });
    }
    const total = Object.values(campaign.scoring.weights).reduce((sum, weight) => sum + weight, 0);
    if (total !== 100) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "weights_must_total_100", path: ["scoring", "weights"] });
    }
    if (campaign.enabled && campaign.market.countries.length + campaign.market.regions.length === 0) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "market_required", path: ["market"] });
    }
    if (campaign.enabled && !campaign.sources.some((source) => source.enabled)) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "source_required", path: ["sources"] });
    }
  });

export type AcquisitionV2CampaignInput = z.infer<typeof acquisitionV2CampaignInputSchema>;

export const acquisitionLeaseRequestSchema = z.object({
  workerId: z.string().trim().min(1).max(120),
  workerVersion: z.string().trim().min(1).max(120).optional(),
  contractVersions: z.array(z.number().int().positive()).min(1).max(10),
  sourceTypes: z.array(z.literal("linkedin_jobs")).min(1),
});

const progressCountersSchema = z.object({
  queryCount: z.number().int().nonnegative().default(0),
  fetchedCount: z.number().int().nonnegative().default(0),
  deliveredCount: z.number().int().nonnegative().default(0),
  failedCount: z.number().int().nonnegative().default(0),
  estimatedRequestCount: z.number().int().nonnegative().default(0),
  actualRequestCount: z.number().int().nonnegative().default(0),
  spoolDepth: z.number().int().nonnegative().default(0),
  oldestSpoolAgeSeconds: z.number().int().nonnegative().default(0),
});

export const acquisitionHeartbeatSchema = z.object({
  leaseToken: z.string().min(20).max(200),
  sequence: z.number().int().nonnegative(),
  progress: progressCountersSchema,
});

const metadataValueSchema = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]);
const metadataSchema = z.record(z.string().max(80), metadataValueSchema).superRefine((value, context) => {
  if (Object.keys(value).length > 40 || JSON.stringify(value).length > 8_192) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "metadata_too_large" });
  }
});

function isLinkedInJobUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return /(^|\.)linkedin\.com$/i.test(url.hostname) &&
      (/^\/jobs\/view\/[^/]+\/?$/i.test(url.pathname) || /^\/jobs\/collections\/[^/]+\/?$/i.test(url.pathname));
  } catch {
    return false;
  }
}

function isLinkedInCompanyUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return /(^|\.)linkedin\.com$/i.test(url.hostname) && /^\/company\/[^/]+\/?$/i.test(url.pathname);
  } catch {
    return false;
  }
}

export const acquisitionObservationSchema = z.object({
  externalId: z.string().trim().min(1).max(200),
  jobUrl: z.string().url().max(2_000).refine(isLinkedInJobUrl, "invalid_linkedin_job_url"),
  jobTitle: z.string().trim().min(1).max(500),
  companyName: z.string().trim().min(1).max(300),
  companyUrl: z.string().url().max(2_000).refine(isLinkedInCompanyUrl, "invalid_linkedin_company_url").optional().nullable(),
  sourceCompanyId: z.string().trim().max(300).optional().nullable(),
  location: z.string().trim().min(1).max(300),
  publishedAt: z.string().datetime({ offset: true }).optional().nullable(),
  isRemote: z.boolean().optional().nullable(),
  jobType: z.string().trim().max(120).optional().nullable(),
  descriptionExcerpt: z.string().max(2_000).optional().nullable(),
  observedAt: z.string().datetime({ offset: true }),
  metadata: metadataSchema.optional(),
});

export type AcquisitionObservationInput = z.infer<typeof acquisitionObservationSchema>;

export const acquisitionObservationBatchSchema = z.object({
  leaseToken: z.string().min(20).max(200),
  contractVersion: z.literal(ACQUISITION_CONTRACT_VERSION),
  sequence: z.number().int().nonnegative(),
  observations: z.array(acquisitionObservationSchema).min(1).max(100),
});

export const acquisitionRunCompletionSchema = z.object({
  leaseToken: z.string().min(20).max(200),
  status: z.enum(["succeeded", "partial", "throttled", "failed"]),
  progress: progressCountersSchema,
  errorCode: z.string().trim().max(120).optional().nullable(),
  errorSummary: z.string().trim().max(1_000).optional().nullable(),
  retryAfterSeconds: z.number().int().min(60).max(86_400).optional().nullable(),
  expectedBatchCount: z.number().int().nonnegative().optional(),
});

export type AcquisitionRunCompletion = z.input<typeof acquisitionRunCompletionSchema>;


export const acquisitionProspectStatusSchema = z.enum([
  "queued",
  "action_ready",
  "needs_review",
  "rejected",
  "accepted",
  "dismissed",
  "converted",
  "archived",
]);

export type AcquisitionProspectStatus = z.infer<typeof acquisitionProspectStatusSchema>;

import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  ne,
  notExists,
  or,
  sql as dsql,
} from "drizzle-orm";
import { businessDayBounds } from "@/common/business-days";
import { features } from "@/config/env";
import { newId } from "@/common/ids";
import { sha256Hex } from "@/common/crypto";
import type { DbOrTx, Tx } from "@/db/client";
import { advisoryLock } from "@/db/lock";
import {
  acquisitionCampaignProspects,
  acquisitionCampaignRevisions,
  acquisitionCampaigns,
  acquisitionProspectCompanies,
  acquisitionProspectEvidence,
  acquisitionProspectEvidenceRevisions,
  acquisitionIdentityClaims,
  acquisitionObservationRevisions,
  acquisitionRunObservationRevisions,
  acquisitionScoreEvaluations,
  acquisitionSourceItems,
  acquisitionRunObservations,
  acquisitionRuns,
  acquisitionSourceObservations,
  deals,
  jobOutbox,
  pipelines,
  type AcquisitionCampaignSnapshot,
  type AcquisitionV2Config,
} from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { enqueueJob } from "@/modules/jobs/service";
import {
  getCampaignProspectForScoring,
  evidenceForCampaignProspect,
  evidenceRevisionsForCampaignProspect,
  currentCampaignRevision,
  identityClaimsForProspect,
  countSurfacedOnDay,
} from "./repository";
import {
  buildProspectIdentity,
  canTransitionProspect,
  corroboratedConfidence,
  normalizeLinkedInCompanyUrl,
  normalizeLinkedInJobUrl,
  scoreProspect,
} from "./scoring";
import {
  ACQUISITION_CONTRACT_VERSION,
  acquisitionCampaignInputSchema,
  type AcquisitionCampaignInput,
  type AcquisitionObservationInput,
  type AcquisitionProspectStatus,
  acquisitionV2CampaignInputSchema,
  type AcquisitionV2CampaignInput,
} from "./validation";
import { revisionFor } from "./revisions";
import { scoreProspectV2 } from "./scoring-v2";
import type { AcquisitionSignalPack } from "./sectors";

export function campaignSnapshot(
  campaign: typeof acquisitionCampaigns.$inferSelect,
): AcquisitionCampaignSnapshot {
  return {
    contractVersion: ACQUISITION_CONTRACT_VERSION,
    campaignId: campaign.id,
    name: campaign.name,
    sectorKey: campaign.sectorKey,
    sourceType: campaign.sourceType,
    searchTerms: campaign.searchTerms,
    locations: campaign.locations,
    requiredSignals: campaign.requiredSignals,
    excludedTerms: campaign.excludedTerms,
    painCategories: campaign.painCategories,
    recencyHours: campaign.recencyHours,
    perQueryLimit: campaign.perQueryLimit,
    dryRun: campaign.dryRun,
  };
}

async function assertPipelineBrand(tx: DbOrTx, pipelineId: string, brandId: string): Promise<void> {
  const pipeline = (
    await tx.select().from(pipelines).where(eq(pipelines.id, pipelineId)).limit(1)
  )[0];
  if (!pipeline) throw new Error("Pipeline not found");
  if (pipeline.brandId !== brandId) throw new Error("Pipeline does not belong to the selected brand");
}

export async function createCampaign(
  tx: DbOrTx,
  input: AcquisitionCampaignInput,
  actorUserId: string,
): Promise<string> {
  const parsed = acquisitionCampaignInputSchema.parse(input);
  await assertPipelineBrand(tx, parsed.targetPipelineId, parsed.brandId);
  const id = newId("acqcmp");
  const now = new Date();
  await tx.insert(acquisitionCampaigns).values({
    id,
    ...parsed,
    description: parsed.description ?? null,
    defaultOwnerId: parsed.defaultOwnerId ?? null,
    nextRunAt: parsed.enabled ? now : null,
    createdBy: actorUserId,
    updatedBy: actorUserId,
  });
  await writeAudit(tx, {
    actorUserId,
    action: "acquisition.campaign_created",
    entityType: "acquisition_campaign",
    entityId: id,
    after: {
      name: parsed.name,
      sectorKey: parsed.sectorKey,
      searchTerms: parsed.searchTerms,
      enabled: parsed.enabled,
      dryRun: parsed.dryRun,
    },
  });
  return id;
}

function v2Config(input: AcquisitionV2CampaignInput): AcquisitionV2Config {
  return {
    market: input.market,
    icp: input.icp,
    signalPacks: input.signalPacks,
    sources: input.sources,
    eligibility: input.eligibility,
    scoring: input.scoring,
    decision: input.decision,
  };
}

/**
 * The legacy job-post fields, read off the campaign's own packs (PART-01): the
 * jobs source searches the terms of the packs marked `searchesJobs`, excludes
 * every negative concept's, and counts the pain packs' as pain.
 */
function linkedInCompatibility(input: AcquisitionV2CampaignInput) {
  const selected = input.signalPacks;
  return {
    searchTerms: selected.filter((pack) => pack.searchesJobs).flatMap((pack) => pack.concepts.flatMap((concept) => [...concept.terms])).slice(0, 20),
    locations: [...input.market.countries, ...input.market.regions].slice(0, 20),
    requiredSignals: [],
    excludedTerms: selected.flatMap((pack) => pack.concepts.filter((concept) => concept.negative).flatMap((concept) => [...concept.terms])).slice(0, 40),
    painCategories: selected
      .filter((pack) => pack.family === "pain_intent")
      .flatMap((pack) => pack.concepts.flatMap((concept) => [...concept.terms]))
      .slice(0, 40),
  };
}

async function insertV2Revision(
  tx: DbOrTx,
  campaignId: string,
  revisionNumber: number,
  input: AcquisitionV2CampaignInput,
  actorUserId: string,
): Promise<string> {
  const id = newId("acqrev");
  await tx.insert(acquisitionCampaignRevisions).values({
    id,
    campaignId,
    revisionNumber,
    modelVersion: 2,
    sourceConfiguration: { sources: input.sources },
    marketPolicy: input.market,
    icpProfile: input.icp,
    signalPacks: input.signalPacks,
    eligibilityPolicy: input.eligibility,
    scoringPolicy: input.scoring,
    decisionPolicy: input.decision,
    policyComplete: true,
    createdBy: actorUserId,
  });
  return id;
}

/** A campaign may only search with a source this instance has switched on (the campaign form and save_campaign). */
export function assertSourcesEnabled(sourceTypes: readonly string[]): void {
  if (sourceTypes.some((source) => !features.acquisitionAdapter(source))) {
    throw new Error("One or more selected source adapters are disabled.");
  }
}

export async function createV2Campaign(
  tx: DbOrTx,
  input: AcquisitionV2CampaignInput,
  actorUserId: string,
): Promise<string> {
  const parsed = acquisitionV2CampaignInputSchema.parse(input);
  await assertPipelineBrand(tx, parsed.targetPipelineId, parsed.brandId);
  const id = newId("acqcmp");
  const now = new Date();
  const compatibility = linkedInCompatibility(parsed);
  await tx.insert(acquisitionCampaigns).values({
    id,
    name: parsed.name,
    description: parsed.description ?? null,
    brandId: parsed.brandId,
    targetPipelineId: parsed.targetPipelineId,
    defaultOwnerId: parsed.defaultOwnerId ?? null,
    acceptAs: parsed.acceptAs ?? "lead",
    sourceType: "linkedin_jobs",
    sectorKey: null,
    ...compatibility,
    recencyHours: parsed.eligibility.maximumEvidenceAgeDays * 24,
    perQueryLimit: Math.min(50, parsed.sources.find((source) => source.sourceType === "linkedin_jobs")?.perRunRequestLimit ?? 25),
    cadenceMinutes: parsed.cadenceMinutes,
    dailyCap: parsed.decision.dailyCap,
    readyThreshold: parsed.decision.readyThreshold,
    reviewThreshold: parsed.decision.reviewThreshold,
    enabled: parsed.enabled,
    dryRun: parsed.decision.dryRun,
    modelVersion: 2,
    legacy: false,
    nextRunAt: parsed.enabled ? now : null,
    createdBy: actorUserId,
    updatedBy: actorUserId,
  });
  const revisionId = await insertV2Revision(tx, id, 1, parsed, actorUserId);
  await tx.update(acquisitionCampaigns).set({ currentRevisionId: revisionId }).where(eq(acquisitionCampaigns.id, id));
  await writeAudit(tx, {
    actorUserId,
    action: "acquisition.v2_campaign_created",
    entityType: "acquisition_campaign",
    entityId: id,
    after: { modelVersion: 2, revisionId, config: v2Config(parsed) },
  });
  return id;
}

export async function updateV2Campaign(
  tx: Tx,
  id: string,
  input: AcquisitionV2CampaignInput,
  actorUserId: string,
): Promise<void> {
  const parsed = acquisitionV2CampaignInputSchema.parse(input);
  await tx.execute(dsql`SELECT id FROM acquisition_campaigns WHERE id = ${id} FOR UPDATE`);
  const before = (await tx.select().from(acquisitionCampaigns).where(eq(acquisitionCampaigns.id, id)).limit(1))[0];
  if (!before || before.archivedAt) throw new Error("Campaign not found");
  if (before.modelVersion !== 2) throw new Error("legacy_campaign_read_only");
  await assertPipelineBrand(tx, parsed.targetPipelineId, parsed.brandId);
  const latest = await tx
    .select({ revisionNumber: acquisitionCampaignRevisions.revisionNumber })
    .from(acquisitionCampaignRevisions)
    .where(eq(acquisitionCampaignRevisions.campaignId, id))
    .orderBy(dsql`${acquisitionCampaignRevisions.revisionNumber} DESC`)
    .limit(1);
  const revisionId = await insertV2Revision(tx, id, (latest[0]?.revisionNumber ?? 0) + 1, parsed, actorUserId);
  const compatibility = linkedInCompatibility(parsed);
  const now = new Date();
  await tx.update(acquisitionCampaigns).set({
    name: parsed.name,
    description: parsed.description ?? null,
    brandId: parsed.brandId,
    targetPipelineId: parsed.targetPipelineId,
    defaultOwnerId: parsed.defaultOwnerId ?? null,
    acceptAs: parsed.acceptAs ?? before.acceptAs,
    ...compatibility,
    recencyHours: parsed.eligibility.maximumEvidenceAgeDays * 24,
    perQueryLimit: Math.min(50, parsed.sources.find((source) => source.sourceType === "linkedin_jobs")?.perRunRequestLimit ?? 25),
    cadenceMinutes: parsed.cadenceMinutes,
    dailyCap: parsed.decision.dailyCap,
    readyThreshold: parsed.decision.readyThreshold,
    reviewThreshold: parsed.decision.reviewThreshold,
    enabled: parsed.enabled,
    dryRun: parsed.decision.dryRun,
    currentRevisionId: revisionId,
    nextRunAt: parsed.enabled ? (before.enabled ? before.nextRunAt : now) : null,
    updatedBy: actorUserId,
    updatedAt: now,
  }).where(eq(acquisitionCampaigns.id, id));
  await writeAudit(tx, {
    actorUserId,
    action: "acquisition.v2_campaign_revised",
    entityType: "acquisition_campaign",
    entityId: id,
    before: { revisionId: before.currentRevisionId },
    after: { revisionId, config: v2Config(parsed) },
  });
  const matches = await tx.select({ id: acquisitionCampaignProspects.id }).from(acquisitionCampaignProspects).where(eq(acquisitionCampaignProspects.campaignId, id));
  for (const match of matches) {
    await enqueueJob(tx, "acquisition.score", { campaignProspectId: match.id }, { idempotencyKey: `acquisition-score:${match.id}:${revisionId}` });
  }
}

/**
 * Replace a campaign's signal packs and nothing else (set_campaign_signal_packs,
 * PART-01): a new revision from the current one with these packs, as the
 * campaign form's save makes one, so its prospects are scored again.
 */
/**
 * A campaign's packs replaced, and what its accepted prospects become (PART-16),
 * as its form saves them: either left out stays as it is. A new revision.
 */
export async function setCampaignSignalPacks(
  tx: Tx,
  id: string,
  signalPacks: unknown,
  actorUserId: string,
  acceptAs?: "lead" | "deal",
): Promise<{ signalPacks: AcquisitionSignalPack[]; acceptAs: "lead" | "deal" }> {
  const [campaign] = await tx.select().from(acquisitionCampaigns).where(eq(acquisitionCampaigns.id, id)).limit(1);
  if (!campaign || campaign.archivedAt) throw new Error("Campaign not found");
  const [revision] = await tx
    .select()
    .from(acquisitionCampaignRevisions)
    .where(eq(acquisitionCampaignRevisions.campaignId, id))
    .orderBy(dsql`${acquisitionCampaignRevisions.revisionNumber} DESC`)
    .limit(1);
  if (campaign.modelVersion !== 2 || !revision) throw new Error("legacy_campaign_read_only");
  const decision = revision.decisionPolicy as AcquisitionV2CampaignInput["decision"];
  const input = acquisitionV2CampaignInputSchema.parse({
    name: campaign.name,
    description: campaign.description,
    brandId: campaign.brandId,
    targetPipelineId: campaign.targetPipelineId,
    defaultOwnerId: campaign.defaultOwnerId,
    acceptAs: acceptAs ?? campaign.acceptAs,
    market: revision.marketPolicy,
    icp: revision.icpProfile,
    signalPacks: signalPacks ?? revision.signalPacks,
    sources: (revision.sourceConfiguration as { sources?: unknown }).sources,
    eligibility: revision.eligibilityPolicy,
    scoring: revision.scoringPolicy,
    decision: { ...decision, dryRun: campaign.dryRun },
    cadenceMinutes: campaign.cadenceMinutes,
    enabled: campaign.enabled,
  });
  await updateV2Campaign(tx, id, input, actorUserId);
  return { signalPacks: input.signalPacks, acceptAs: input.acceptAs ?? campaign.acceptAs };
}

/**
 * What a new campaign's form starts from: the packs of the campaign revised
 * last. A fresh install has none, and its first campaign starts empty.
 */
export async function latestSignalPacks(db: DbOrTx): Promise<AcquisitionSignalPack[]> {
  const [row] = await db
    .select({ packs: acquisitionCampaignRevisions.signalPacks })
    .from(acquisitionCampaignRevisions)
    .innerJoin(acquisitionCampaigns, eq(acquisitionCampaigns.currentRevisionId, acquisitionCampaignRevisions.id))
    .where(isNull(acquisitionCampaigns.archivedAt))
    .orderBy(desc(acquisitionCampaignRevisions.createdAt))
    .limit(1);
  return (row?.packs ?? []).filter((pack) => typeof pack === "object");
}

export async function archiveCampaign(
  tx: Tx,
  id: string,
  actorUserId: string,
): Promise<void> {
  await tx.execute(dsql`SELECT id FROM acquisition_campaigns WHERE id = ${id} FOR UPDATE`);
  const now = new Date();
  const archived = await tx
    .update(acquisitionCampaigns)
    .set({ enabled: false, nextRunAt: null, archivedAt: now, updatedBy: actorUserId, updatedAt: now })
    .where(eq(acquisitionCampaigns.id, id))
    .returning({ id: acquisitionCampaigns.id });
  if (archived.length === 0) throw new Error("Campaign not found");
  await writeAudit(tx, {
    actorUserId,
    action: "acquisition.campaign_archived",
    entityType: "acquisition_campaign",
    entityId: id,
  });
}

interface CampaignDeletionSummary {
  campaignId: string;
  runs: number;
  prospects: number;
  observations: number;
  prospectCompanies: number;
  pendingJobs: number;
}

export async function deleteCampaignPermanently(
  tx: Tx,
  id: string,
  actorUserId: string,
): Promise<CampaignDeletionSummary> {
  await tx.execute(
    dsql`SELECT pg_advisory_xact_lock(hashtext('codefox-acquisition-global-lease'))`,
  );
  await tx.execute(dsql`SELECT id FROM acquisition_campaigns WHERE id = ${id} FOR UPDATE`);
  const campaign = (
    await tx.select().from(acquisitionCampaigns).where(eq(acquisitionCampaigns.id, id)).limit(1)
  )[0];
  if (!campaign) throw new Error("campaign_not_found");
  await advisoryLock(tx, `acquisition-cap:${id}`);

  const lateDeliveryCutoff = new Date(Date.now() - 24 * 60 * 60_000);
  const activeRun = (
    await tx
      .select({ id: acquisitionRuns.id })
      .from(acquisitionRuns)
      .where(
        and(
          eq(acquisitionRuns.campaignId, id),
          or(
            eq(acquisitionRuns.status, "running"),
            and(
              eq(acquisitionRuns.status, "abandoned"),
              gte(acquisitionRuns.startedAt, lateDeliveryCutoff),
            ),
          ),
        ),
      )
      .limit(1)
  )[0];
  if (activeRun) throw new Error("campaign_has_active_run");

  await tx.execute(
    dsql`SELECT id FROM acquisition_campaign_prospects WHERE campaign_id = ${id} ORDER BY id FOR UPDATE`,
  );
  await tx.execute(dsql`
    SELECT pc.id
    FROM acquisition_prospect_companies pc
    INNER JOIN acquisition_campaign_prospects cp ON cp.prospect_company_id = pc.id
    WHERE cp.campaign_id = ${id}
    ORDER BY pc.id
    FOR UPDATE OF pc
  `);
  const runs = await tx
    .select({ id: acquisitionRuns.id })
    .from(acquisitionRuns)
    .where(eq(acquisitionRuns.campaignId, id));
  const prospects = await tx
    .select({
      id: acquisitionCampaignProspects.id,
      prospectCompanyId: acquisitionCampaignProspects.prospectCompanyId,
      linkedCompanyId: acquisitionProspectCompanies.companyId,
      acceptedCompanyId: acquisitionCampaignProspects.acceptedCompanyId,
      contactFindingTaskId: acquisitionCampaignProspects.contactFindingTaskId,
      convertedDealId: acquisitionCampaignProspects.convertedDealId,
    })
    .from(acquisitionCampaignProspects)
    .innerJoin(
      acquisitionProspectCompanies,
      eq(acquisitionProspectCompanies.id, acquisitionCampaignProspects.prospectCompanyId),
    )
    .where(eq(acquisitionCampaignProspects.campaignId, id));
  const runIds = runs.map((run) => run.id);
  const prospectIds = prospects.map((prospect) => prospect.id);
  const prospectCompanyIds = [...new Set(prospects.map((prospect) => prospect.prospectCompanyId))];
  const retainedDealIds = [
    ...new Set(
      prospects
        .map((prospect) => prospect.convertedDealId)
        .filter((value): value is string => Boolean(value)),
    ),
  ];
  const retainedDeals = retainedDealIds.length
    ? await tx
        .select({ contactId: deals.contactId, companyId: deals.companyId })
        .from(deals)
        .where(inArray(deals.id, retainedDealIds))
    : [];
  const retainedCrmRecordIds = {
    companyIds: [
      ...new Set(
        [
          ...prospects.flatMap((prospect) => [
            prospect.linkedCompanyId,
            prospect.acceptedCompanyId,
          ]),
          ...retainedDeals.map((deal) => deal.companyId),
        ].filter((value): value is string => Boolean(value)),
      ),
    ],
    contactIds: [...new Set(retainedDeals.map((deal) => deal.contactId))],
    taskIds: [
      ...new Set(
        prospects
          .map((prospect) => prospect.contactFindingTaskId)
          .filter((value): value is string => Boolean(value)),
      ),
    ],
    dealIds: retainedDealIds,
  };
  const runObservationRows = runIds.length
    ? await tx
        .select({ id: acquisitionRunObservations.observationId })
        .from(acquisitionRunObservations)
        .where(inArray(acquisitionRunObservations.runId, runIds))
    : [];
  const evidenceRows = prospectIds.length
    ? await tx
        .select({ id: acquisitionProspectEvidence.observationId })
        .from(acquisitionProspectEvidence)
        .where(inArray(acquisitionProspectEvidence.campaignProspectId, prospectIds))
    : [];
  const observationIds = [
    ...new Set([...runObservationRows, ...evidenceRows].map((row) => row.id)),
  ];

  const deletedJobs = prospectIds.length
    ? await tx
        .delete(jobOutbox)
        .where(
          and(
            eq(jobOutbox.kind, "acquisition.score"),
            inArray(jobOutbox.status, ["pending", "failed"]),
            inArray(dsql<string>`${jobOutbox.payload}->>'campaignProspectId'`, prospectIds),
          ),
        )
        .returning({ id: jobOutbox.id })
    : [];
  const deletedProspects = prospectIds.length
    ? await tx
        .delete(acquisitionCampaignProspects)
        .where(inArray(acquisitionCampaignProspects.id, prospectIds))
        .returning({ id: acquisitionCampaignProspects.id })
    : [];
  const deletedRuns = runIds.length
    ? await tx
        .delete(acquisitionRuns)
        .where(inArray(acquisitionRuns.id, runIds))
        .returning({ id: acquisitionRuns.id })
    : [];
  const deletedObservations = observationIds.length
    ? await tx
        .delete(acquisitionSourceObservations)
        .where(
          and(
            inArray(acquisitionSourceObservations.id, observationIds),
            notExists(
              tx
                .select({ id: acquisitionRunObservations.observationId })
                .from(acquisitionRunObservations)
                .where(
                  eq(
                    acquisitionRunObservations.observationId,
                    acquisitionSourceObservations.id,
                  ),
                ),
            ),
            notExists(
              tx
                .select({ id: acquisitionProspectEvidence.observationId })
                .from(acquisitionProspectEvidence)
                .where(
                  eq(
                    acquisitionProspectEvidence.observationId,
                    acquisitionSourceObservations.id,
                  ),
                ),
            ),
          ),
        )
        .returning({ id: acquisitionSourceObservations.id })
    : [];
  const deletedProspectCompanies = prospectCompanyIds.length
    ? await tx
        .delete(acquisitionProspectCompanies)
        .where(
          and(
            inArray(acquisitionProspectCompanies.id, prospectCompanyIds),
            notExists(
              tx
                .select({ id: acquisitionCampaignProspects.prospectCompanyId })
                .from(acquisitionCampaignProspects)
                .where(
                  eq(
                    acquisitionCampaignProspects.prospectCompanyId,
                    acquisitionProspectCompanies.id,
                  ),
                ),
            ),
          ),
        )
        .returning({ id: acquisitionProspectCompanies.id })
    : [];

  await tx.delete(acquisitionCampaigns).where(eq(acquisitionCampaigns.id, id));
  const summary: CampaignDeletionSummary = {
    campaignId: id,
    runs: deletedRuns.length,
    prospects: deletedProspects.length,
    observations: deletedObservations.length,
    prospectCompanies: deletedProspectCompanies.length,
    pendingJobs: deletedJobs.length,
  };
  await writeAudit(tx, {
    actorUserId,
    action: "acquisition.campaign_deleted",
    entityType: "acquisition_campaign",
    entityId: id,
    before: {
      ...campaignSnapshot(campaign),
      description: campaign.description,
      brandId: campaign.brandId,
      targetPipelineId: campaign.targetPipelineId,
      defaultOwnerId: campaign.defaultOwnerId,
      cadenceMinutes: campaign.cadenceMinutes,
      dailyCap: campaign.dailyCap,
      scoreWeights: campaign.scoreWeights,
      readyThreshold: campaign.readyThreshold,
      reviewThreshold: campaign.reviewThreshold,
      enabled: campaign.enabled,
      nextRunAt: campaign.nextRunAt?.toISOString() ?? null,
      lastRunAt: campaign.lastRunAt?.toISOString() ?? null,
      archivedAt: campaign.archivedAt?.toISOString() ?? null,
      consecutiveFailures: campaign.consecutiveFailures,
      createdBy: campaign.createdBy,
      updatedBy: campaign.updatedBy,
      createdAt: campaign.createdAt.toISOString(),
      updatedAt: campaign.updatedAt.toISOString(),
    },
    after: { deleted: true, ...summary, retainedCrmRecordIds },
  });
  return summary;
}

interface IngestObservationResult {
  kind: "inserted" | "updated" | "duplicate" | "invalid";
  campaignProspectId?: string;
  observationId?: string;
  revisionId?: string;
  error?: string;
}

export async function ingestObservation(
  tx: DbOrTx,
  input: {
    campaignId: string;
    runId: string;
    contractVersion: number;
    observation: AcquisitionObservationInput;
  },
): Promise<IngestObservationResult> {
  const identity = buildProspectIdentity(input.observation);
  if (!identity) return { kind: "invalid", error: "invalid_company_identity" };
  await advisoryLock(tx, `observation:linkedin_jobs:${input.observation.externalId}`);
  await advisoryLock(tx, `prospect:${identity.identityKey}`);
  const observedAt = new Date(input.observation.observedAt);
  const publishedAt = input.observation.publishedAt
    ? new Date(input.observation.publishedAt)
    : null;
  const canonicalJobUrl = normalizeLinkedInJobUrl(input.observation.jobUrl);
  if (!canonicalJobUrl) return { kind: "invalid", error: "invalid_linkedin_job_url" };
  const normalizedPayload = {
    externalId: input.observation.externalId,
    jobUrl: canonicalJobUrl,
    jobTitle: input.observation.jobTitle,
    companyName: input.observation.companyName,
    normalizedCompanyName: identity.normalizedName,
    companyUrl: normalizeLinkedInCompanyUrl(input.observation.companyUrl),
    sourceCompanyId: input.observation.sourceCompanyId?.trim() || null,
    location: input.observation.location,
    publishedAt: input.observation.publishedAt ?? null,
    isRemote: input.observation.isRemote ?? null,
    jobType: input.observation.jobType ?? null,
    descriptionExcerpt: input.observation.descriptionExcerpt ?? null,
    metadata: input.observation.metadata ?? null,
  };
  const payloadHash = sha256Hex(JSON.stringify(normalizedPayload));

  let sourceItem = (
    await tx.select().from(acquisitionSourceItems).where(and(
      eq(acquisitionSourceItems.sourceType, "linkedin_jobs"),
      eq(acquisitionSourceItems.externalId, input.observation.externalId),
    )).limit(1)
  )[0];
  if (!sourceItem) {
    const sourceItemId = newId("acqitem");
    await tx.insert(acquisitionSourceItems).values({
      id: sourceItemId,
      sourceType: "linkedin_jobs",
      externalId: input.observation.externalId,
      canonicalUrl: canonicalJobUrl,
    });
    sourceItem = (await tx.select().from(acquisitionSourceItems).where(eq(acquisitionSourceItems.id, sourceItemId)).limit(1))[0]!;
  }
  const currentRevision = sourceItem.currentRevisionId
    ? (await tx.select().from(acquisitionObservationRevisions).where(eq(acquisitionObservationRevisions.id, sourceItem.currentRevisionId)).limit(1))[0]
    : undefined;
  let revisionId = currentRevision?.id;
  // See `revisionFor`: back to an earlier revision means its score key is spent.
  let scoreKey: string | undefined;
  let revisionKind: "inserted" | "updated" | "duplicate" = currentRevision
    ? currentRevision.payloadHash === payloadHash ? "duplicate" : "updated"
    : "inserted";
  if (!currentRevision || currentRevision.payloadHash !== payloadHash) {
    const provenance = input.observation.metadata ? [input.observation.metadata] : [];
    const revision = await revisionFor(tx, sourceItem.id, payloadHash, {
      normalizedPayload,
      sourcePublishedAt: publishedAt,
      observedAt,
      language: typeof input.observation.metadata?.language === "string" ? input.observation.metadata.language : null,
      geography: { raw: input.observation.location },
      queryProvenance: provenance,
      rawPayloadHash: typeof input.observation.metadata?.rawPayloadHash === "string" ? input.observation.metadata.rawPayloadHash : payloadHash,
    });
    revisionId = revision.id;
    if (revision.reused) scoreKey = `${revision.id}:${observedAt.getTime()}`;
    await tx.update(acquisitionSourceItems).set({
      canonicalUrl: canonicalJobUrl,
      currentRevisionId: revisionId,
      updatedAt: new Date(),
    }).where(eq(acquisitionSourceItems.id, sourceItem.id));
  }
  await tx.insert(acquisitionRunObservationRevisions).values({
    runId: input.runId,
    revisionId: revisionId!,
  }).onConflictDoNothing();

  const existingObservation = (
    await tx
      .select()
      .from(acquisitionSourceObservations)
      .where(
        and(
          eq(acquisitionSourceObservations.sourceType, "linkedin_jobs"),
          eq(acquisitionSourceObservations.externalId, input.observation.externalId),
        ),
      )
      .limit(1)
  )[0];

  let observationId: string;
  let kind: IngestObservationResult["kind"];
  if (existingObservation) {
    if (existingObservation.normalizedCompanyName !== identity.normalizedName) {
      return { kind: "invalid", error: "source_identity_conflict" };
    }
    const companyUrl = normalizeLinkedInCompanyUrl(input.observation.companyUrl);
    const existingCompanyUrl = normalizeLinkedInCompanyUrl(existingObservation.companyUrl);
    if (
      (existingObservation.sourceCompanyId &&
        input.observation.sourceCompanyId &&
        existingObservation.sourceCompanyId !== input.observation.sourceCompanyId) ||
      (existingCompanyUrl && companyUrl && existingCompanyUrl !== companyUrl)
    ) {
      return { kind: "invalid", error: "source_identity_conflict" };
    }
    observationId = existingObservation.id;
    kind = revisionKind;
    if (revisionKind !== "duplicate") await tx
      .update(acquisitionSourceObservations)
      .set({
        lastSeenAt: observedAt > existingObservation.lastSeenAt ? observedAt : existingObservation.lastSeenAt,
        jobUrl: canonicalJobUrl,
        jobTitle: input.observation.jobTitle,
        companyName: input.observation.companyName,
        companyUrl: input.observation.companyUrl ?? existingObservation.companyUrl,
        sourceCompanyId: input.observation.sourceCompanyId ?? existingObservation.sourceCompanyId,
        location: input.observation.location,
        publishedAt,
        isRemote: input.observation.isRemote ?? null,
        jobType: input.observation.jobType ?? null,
        descriptionExcerpt: input.observation.descriptionExcerpt ?? null,
        metadata: input.observation.metadata ?? null,
        updatedAt: new Date(),
      })
      .where(eq(acquisitionSourceObservations.id, observationId));
  } else {
    observationId = newId("acqobs");
    kind = "inserted";
    await tx.insert(acquisitionSourceObservations).values({
      id: observationId,
      sourceType: "linkedin_jobs",
      externalId: input.observation.externalId,
      jobUrl: canonicalJobUrl,
      jobTitle: input.observation.jobTitle,
      companyName: input.observation.companyName,
      normalizedCompanyName: identity.normalizedName,
      companyUrl: input.observation.companyUrl ?? null,
      sourceCompanyId: input.observation.sourceCompanyId ?? null,
      location: input.observation.location,
      publishedAt,
      isRemote: input.observation.isRemote ?? null,
      jobType: input.observation.jobType ?? null,
      descriptionExcerpt: input.observation.descriptionExcerpt ?? null,
      contractVersion: input.contractVersion,
      metadata: input.observation.metadata ?? null,
      firstSeenAt: observedAt,
      lastSeenAt: observedAt,
    });
  }

  await tx
    .insert(acquisitionRunObservations)
    .values({ runId: input.runId, observationId })
    .onConflictDoNothing();

  await advisoryLock(tx, `acquisition-cap:${input.campaignId}`);
  let prospect = (
    await tx
      .select()
      .from(acquisitionProspectCompanies)
      .where(eq(acquisitionProspectCompanies.identityKey, identity.identityKey))
      .limit(1)
  )[0];

  if (!prospect && identity.confidence === "strong") {
    prospect = (
      await tx
        .select()
        .from(acquisitionProspectCompanies)
        .where(
          and(
            eq(acquisitionProspectCompanies.normalizedName, identity.normalizedName),
            eq(acquisitionProspectCompanies.primaryLocation, input.observation.location),
            inArray(acquisitionProspectCompanies.identityConfidence, [
              "provisional",
              "corroborated",
            ]),
          ),
        )
        .limit(1)
    )[0];
    if (prospect) {
      await tx
        .update(acquisitionProspectCompanies)
        .set({
          identityKey: identity.identityKey,
          identityConfidence: "strong",
          sourceCompanyId: input.observation.sourceCompanyId ?? prospect.sourceCompanyId,
          linkedinCompanyUrl:
            normalizeLinkedInCompanyUrl(input.observation.companyUrl) ?? prospect.linkedinCompanyUrl,
          lastObservedAt: observedAt > prospect.lastObservedAt ? observedAt : prospect.lastObservedAt,
          updatedAt: new Date(),
        })
        .where(eq(acquisitionProspectCompanies.id, prospect.id));
    }
  }

  if (!prospect) {
    const prospectId = newId("acqco");
    await tx.insert(acquisitionProspectCompanies).values({
      id: prospectId,
      displayName: input.observation.companyName,
      normalizedName: identity.normalizedName,
      identityKey: identity.identityKey,
      identityConfidence: identity.confidence,
      sourceCompanyId: input.observation.sourceCompanyId ?? null,
      linkedinCompanyUrl: normalizeLinkedInCompanyUrl(input.observation.companyUrl),
      primaryLocation: input.observation.location,
      firstObservedAt: observedAt,
      lastObservedAt: observedAt,
    });
    prospect = (
      await tx
        .select()
        .from(acquisitionProspectCompanies)
        .where(eq(acquisitionProspectCompanies.id, prospectId))
        .limit(1)
    )[0]!;
  } else {
    const conflictingName = prospect.normalizedName !== identity.normalizedName;
    await tx
      .update(acquisitionProspectCompanies)
      .set({
        identityConfidence: conflictingName ? "ambiguous" : prospect.identityConfidence,
        lastObservedAt: observedAt > prospect.lastObservedAt ? observedAt : prospect.lastObservedAt,
        updatedAt: new Date(),
      })
      .where(eq(acquisitionProspectCompanies.id, prospect.id));
  }

  let match = (
    await tx
      .select()
      .from(acquisitionCampaignProspects)
      .where(
        and(
          eq(acquisitionCampaignProspects.campaignId, input.campaignId),
          eq(acquisitionCampaignProspects.prospectCompanyId, prospect.id),
        ),
      )
      .limit(1)
  )[0];
  if (!match) {
    const campaign = (
      await tx
        .select()
        .from(acquisitionCampaigns)
        .where(eq(acquisitionCampaigns.id, input.campaignId))
        .limit(1)
    )[0];
    if (!campaign) throw new Error("Campaign not found");
    const matchId = newId("acqpr");
    await tx.insert(acquisitionCampaignProspects).values({
      id: matchId,
      campaignId: input.campaignId,
      prospectCompanyId: prospect.id,
      ownerId: campaign.defaultOwnerId,
    });
    match = (
      await tx
        .select()
        .from(acquisitionCampaignProspects)
        .where(eq(acquisitionCampaignProspects.id, matchId))
        .limit(1)
    )[0]!;
  }

  await tx
    .insert(acquisitionProspectEvidence)
    .values({ campaignProspectId: match.id, observationId })
    .onConflictDoNothing();
  await tx.insert(acquisitionProspectEvidenceRevisions).values({
    campaignProspectId: match.id,
    revisionId: revisionId!,
  }).onConflictDoNothing();

  const claims = [
    input.observation.sourceCompanyId
      ? { type: "linkedin_company_id", value: input.observation.sourceCompanyId.trim().toLowerCase(), confidence: "strong" }
      : null,
    normalizeLinkedInCompanyUrl(input.observation.companyUrl)
      ? { type: "linkedin_company_url", value: normalizeLinkedInCompanyUrl(input.observation.companyUrl)!, confidence: "strong" }
      : null,
    { type: "company_name", value: identity.normalizedName, confidence: "provisional" },
  ].filter((claim): claim is { type: string; value: string; confidence: string } => Boolean(claim));
  for (const claim of claims) {
    const existingClaim = (await tx.select().from(acquisitionIdentityClaims).where(and(
      eq(acquisitionIdentityClaims.prospectCompanyId, prospect.id),
      eq(acquisitionIdentityClaims.claimType, claim.type),
      eq(acquisitionIdentityClaims.normalizedValue, claim.value),
      eq(acquisitionIdentityClaims.active, true),
    )).limit(1))[0];
    if (existingClaim) {
      await tx.update(acquisitionIdentityClaims).set({
        lastSeenAt: observedAt > existingClaim.lastSeenAt ? observedAt : existingClaim.lastSeenAt,
        revisionId: revisionId!,
      }).where(eq(acquisitionIdentityClaims.id, existingClaim.id));
    } else {
      await tx.insert(acquisitionIdentityClaims).values({
        id: newId("acqclaim"),
        prospectCompanyId: prospect.id,
        claimType: claim.type,
        normalizedValue: claim.value,
        confidence: claim.confidence,
        revisionId: revisionId!,
        firstSeenAt: observedAt,
        lastSeenAt: observedAt,
      });
    }
  }
  await enqueueJob(
    tx,
    "acquisition.score",
    { campaignProspectId: match.id },
    { idempotencyKey: `acquisition-score:${match.id}:${scoreKey ?? revisionId}` },
  );
  return { kind, campaignProspectId: match.id, observationId, revisionId };
}

const AUTOMATIC_STATUSES: AcquisitionProspectStatus[] = [
  "queued",
  "action_ready",
  "needs_review",
  "rejected",
];

/**
 * Daily-cap gate shared by both scoring arms of recomputeCampaignProspect.
 * An action_ready prospect that would push the campaign past its dailyCap for
 * the current Dubai-day is held back as "queued"; one that fits surfaces now.
 * Returns whether this call is a fresh surfacing so the caller can update its
 * own first/last-surfaced bookkeeping (the two arms track it differently).
 */
async function applyDailyCap(
  tx: DbOrTx,
  campaign: { id: string; dailyCap: number },
  status: AcquisitionProspectStatus,
  lastSurfacedAt: Date | null,
  now: Date,
): Promise<{ status: AcquisitionProspectStatus; surfacedNow: boolean }> {
  if (status !== "action_ready") return { status, surfacedNow: false };
  const bounds = businessDayBounds(now);
  const alreadySurfacedToday = Boolean(
    lastSurfacedAt && lastSurfacedAt >= bounds.start && lastSurfacedAt < bounds.end,
  );
  if (alreadySurfacedToday) return { status, surfacedNow: false };
  const surfacedToday = await countSurfacedOnDay(tx, campaign.id, bounds.start, bounds.end);
  if (surfacedToday >= campaign.dailyCap) return { status: "queued", surfacedNow: false };
  return { status, surfacedNow: true };
}

export async function recomputeCampaignProspect(
  tx: DbOrTx,
  campaignProspectId: string,
  now = new Date(),
): Promise<void> {
  let context = await getCampaignProspectForScoring(tx, campaignProspectId);
  if (!context || !AUTOMATIC_STATUSES.includes(context.match.status)) return;
  await advisoryLock(tx, `acquisition-cap:${context.campaign.id}`);
  await tx.execute(
    dsql`SELECT id FROM acquisition_campaign_prospects WHERE id = ${campaignProspectId} FOR UPDATE`,
  );
  context = await getCampaignProspectForScoring(tx, campaignProspectId);
  if (!context || !AUTOMATIC_STATUSES.includes(context.match.status)) return;
  await tx.execute(
    dsql`SELECT id FROM acquisition_prospect_companies WHERE id = ${context.prospect.id} FOR UPDATE`,
  );
  if (context.campaign.modelVersion === 2) {
    const [revision, revisionEvidence, claims] = await Promise.all([
      currentCampaignRevision(tx, context.campaign.id),
      evidenceRevisionsForCampaignProspect(tx, campaignProspectId),
      identityClaimsForProspect(tx, context.prospect.id),
    ]);
    if (!revision) throw new Error("campaign_revision_missing");
    const distinctStrongTypes = new Set(
      claims.filter((claim) => claim.confidence === "strong").map((claim) => claim.claimType),
    );
    const confidence = distinctStrongTypes.size > 0
      ? "strong"
      : new Set(claims.map((claim) => claim.claimType)).size >= 2
        ? "corroborated"
        : context.prospect.identityConfidence === "ambiguous"
          ? "ambiguous"
          : "provisional";
    const scoring = revision.scoringPolicy as {
      version?: number;
      weights?: { accountFit?: number; painIntent?: number; timingMomentum?: number; technicalFit?: number; engagement?: number };
    };
    const decision = revision.decisionPolicy as {
      readyThreshold?: number; reviewThreshold?: number; dryRun?: boolean;
    };
    const eligibility = revision.eligibilityPolicy as {
      requiredGroups?: string[][]; anyGroups?: string[][]; excludedGroups?: string[][];
      minimumIdentityConfidence?: "corroborated" | "strong"; maximumEvidenceAgeDays?: number;
    };
    const result = scoreProspectV2({
      // A revision written before 0191 held keys; 0191 rewrote them as packs, and a string left over scores nothing.
      signalPacks: revision.signalPacks.filter((pack) => typeof pack === "object"),
      weights: {
        accountFit: scoring.weights?.accountFit ?? 25,
        painIntent: scoring.weights?.painIntent ?? 30,
        timingMomentum: scoring.weights?.timingMomentum ?? 20,
        technicalFit: scoring.weights?.technicalFit ?? 15,
        engagement: scoring.weights?.engagement ?? 10,
      },
      readyThreshold: decision.readyThreshold ?? 80,
      reviewThreshold: decision.reviewThreshold ?? 60,
      dryRun: decision.dryRun ?? true,
      maximumEvidenceAgeDays: eligibility.maximumEvidenceAgeDays ?? 30,
      minimumIdentityConfidence: eligibility.minimumIdentityConfidence ?? "corroborated",
      requiredGroups: eligibility.requiredGroups,
      anyGroups: eligibility.anyGroups,
      excludedGroups: eligibility.excludedGroups,
    }, revisionEvidence.map(({ revision: evidence, sourceType }) => ({
      revisionId: evidence.id,
      sourceType,
      payload: evidence.normalizedPayload,
      publishedAt: evidence.sourcePublishedAt,
      observedAt: evidence.observedAt,
    })), confidence, now);

    const capped = await applyDailyCap(tx, context.campaign, result.suggestedStatus, context.match.lastSurfacedAt, now);
    const status = capped.status;
    let firstSurfacedAt = context.match.firstSurfacedAt;
    let lastSurfacedAt = context.match.lastSurfacedAt;
    if (capped.surfacedNow) {
      firstSurfacedAt ??= now;
      lastSurfacedAt = now;
    }
    const evaluationId = newId("acqscore");
    await tx.insert(acquisitionScoreEvaluations).values({
      id: evaluationId,
      campaignProspectId,
      campaignRevisionId: revision.id,
      policyVersion: scoring.version ?? 2,
      eligibilityStatus: result.eligibilityStatus,
      identityConfidence: confidence,
      commercialPriority: result.commercialPriority,
      freshnessStatus: result.freshnessStatus,
      contributions: result.contributions.map((contribution) => ({ ...contribution })),
      evidenceRevisionIds: revisionEvidence.map(({ revision: evidence }) => evidence.id),
      suggestedStatus: status,
      evaluatedAt: now,
      expiresAt: result.expiresAt,
    });
    await tx.update(acquisitionCampaignProspects).set({
      status,
      score: result.commercialPriority,
      commercialPriority: result.commercialPriority,
      eligibilityStatus: result.eligibilityStatus,
      identityGateStatus: result.identityGateStatus,
      freshnessStatus: result.freshnessStatus,
      scorePolicyVersion: scoring.version ?? 2,
      scoredCampaignRevisionId: revision.id,
      scoreExpiresAt: result.expiresAt,
      matchedTerms: [...new Set(result.contributions.flatMap((item) => item.matchedTerms))],
      excludedTerms: result.exclusions,
      scoreExplanation: {
        components: { campaignFit: 0, automationPain: 0, hiringIntensity: 0, recency: 0, identityQuality: 0 },
        matchedRules: result.contributions.map((item) => `${item.packKey}:${item.conceptKey}`),
        excludedRules: result.exclusions,
        evidenceCount: revisionEvidence.length,
        newestEvidenceAt: revisionEvidence[0]?.revision.sourcePublishedAt?.toISOString() ?? null,
        identityReason: confidence,
      },
      firstQualifiedAt: context.match.firstQualifiedAt ?? (result.commercialPriority >= (decision.reviewThreshold ?? 60) ? now : null),
      lastScoredAt: now,
      firstSurfacedAt,
      lastSurfacedAt,
      surfacedAt: firstSurfacedAt,
      updatedAt: now,
    }).where(eq(acquisitionCampaignProspects.id, campaignProspectId));
    if (confidence !== context.prospect.identityConfidence) {
      await tx.update(acquisitionProspectCompanies).set({ identityConfidence: confidence, updatedAt: now })
        .where(eq(acquisitionProspectCompanies.id, context.prospect.id));
    }
    return;
  }
  const evidenceRows = await evidenceForCampaignProspect(tx, campaignProspectId);
  const cutoff = new Date(now.getTime() - context.campaign.recencyHours * 3_600_000);
  const currentEvidence = evidenceRows
    .map((row) => row.observation)
    .filter((observation) => !observation.publishedAt || observation.publishedAt >= cutoff);
  if (currentEvidence.length === 0) {
    await tx.update(acquisitionCampaignProspects).set({
      status: "rejected",
      score: 0,
      commercialPriority: 0,
      freshnessStatus: "stale",
      excludedTerms: ["stale_evidence"],
      lastScoredAt: now,
      updatedAt: now,
    }).where(eq(acquisitionCampaignProspects.id, campaignProspectId));
    return;
  }

  let confidence = corroboratedConfidence(
    context.prospect.identityConfidence,
    currentEvidence.length,
  );
  if (confidence !== "strong") {
    const conflictingStrong = await tx
      .select({ count: dsql<number>`count(*)::int` })
      .from(acquisitionProspectCompanies)
      .where(
        and(
          eq(acquisitionProspectCompanies.normalizedName, context.prospect.normalizedName),
          ne(acquisitionProspectCompanies.id, context.prospect.id),
          eq(acquisitionProspectCompanies.identityConfidence, "strong"),
        ),
      );
    if ((conflictingStrong[0]?.count ?? 0) > 0) confidence = "ambiguous";
  }
  if (confidence !== context.prospect.identityConfidence) {
    await tx
      .update(acquisitionProspectCompanies)
      .set({ identityConfidence: confidence, updatedAt: now })
      .where(eq(acquisitionProspectCompanies.id, context.prospect.id));
  }
  const scored = scoreProspect(
    context.campaign,
    currentEvidence.map((observation) => ({
      jobTitle: observation.jobTitle,
      descriptionExcerpt: observation.descriptionExcerpt,
      location: observation.location,
      publishedAt: observation.publishedAt,
    })),
    confidence,
    now,
  );

  const capped = await applyDailyCap(tx, context.campaign, scored.suggestedStatus, context.match.lastSurfacedAt ?? context.match.surfacedAt, now);
  const status = capped.status;
  let surfacedAt = context.match.lastSurfacedAt ?? context.match.surfacedAt;
  if (capped.surfacedNow) surfacedAt = now;

  await tx
    .update(acquisitionCampaignProspects)
    .set({
      status,
      score: scored.score,
      campaignFitScore: scored.campaignFitScore,
      automationPainScore: scored.automationPainScore,
      hiringIntensityScore: scored.hiringIntensityScore,
      recencyScore: scored.recencyScore,
      identityQualityScore: scored.identityQualityScore,
      matchedTerms: scored.matchedTerms,
      excludedTerms: scored.excludedTerms,
      scoreExplanation: scored.explanation,
      firstQualifiedAt:
        context.match.firstQualifiedAt ??
        (scored.score >= context.campaign.reviewThreshold ? now : null),
      lastScoredAt: now,
      surfacedAt,
      firstSurfacedAt: context.match.firstSurfacedAt ?? surfacedAt,
      lastSurfacedAt: surfacedAt,
      commercialPriority: scored.score,
      freshnessStatus: "current",
      scoreExpiresAt: new Date(now.getTime() + context.campaign.recencyHours * 3_600_000),
      updatedAt: now,
    })
    .where(eq(acquisitionCampaignProspects.id, campaignProspectId));
}

export function assertProspectTransition(
  from: AcquisitionProspectStatus,
  to: AcquisitionProspectStatus,
  rejectionOverrideReason?: string,
): void {
  const verdict = canTransitionProspect(from, to, { rejectionOverrideReason });
  if (!verdict.ok) throw new Error(verdict.reason);
}

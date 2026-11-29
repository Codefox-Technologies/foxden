import { and, eq, inArray, sql as dsql } from "drizzle-orm";
import { sha256Hex } from "@/common/crypto";
import { newId } from "@/common/ids";
import { normalizeCompanyName } from "@/common/normalize";
import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import {
  acquisitionCampaignProspects,
  acquisitionCampaigns,
  acquisitionIdentityClaims,
  acquisitionObservationRevisions,
  acquisitionProspectCompanies,
  acquisitionProspectEvidenceRevisions,
  acquisitionRunObservationRevisions,
  acquisitionSourceItems,
  acquisitionSourcePolicies,
  companies,
  companyEngagement,
  acquisitionCampaignRevisions,
} from "@/db/schema";
import { enqueueJob } from "@/modules/jobs/service";
import { normalizeDomain, recordIdentityClaim } from "./identity";
import { revisionFor } from "./revisions";
import { isUsableCompanyName } from "./scoring";

interface V2SignalInput {
  campaignId: string;
  runId?: string | null;
  sourceType: string;
  externalId: string;
  canonicalUrl: string;
  company: {
    name: string;
    sourceId?: string | null;
    website?: string | null;
    domain?: string | null;
    country?: string | null;
    city?: string | null;
    crmCompanyId?: string | null;
  };
  payload: Record<string, unknown>;
  sourcePublishedAt?: Date | null;
  observedAt: Date;
  language?: string | null;
  geography?: Record<string, unknown> | null;
  queryProvenance?: Array<Record<string, unknown>>;
  rawPayloadHash?: string | null;
}

export async function ingestV2Signal(
  tx: DbOrTx,
  input: V2SignalInput,
): Promise<{ kind: "inserted" | "updated" | "duplicate"; revisionId: string; campaignProspectId: string }> {
  const policy = (await tx.select().from(acquisitionSourcePolicies)
    .where(eq(acquisitionSourcePolicies.sourceType, input.sourceType)).limit(1))[0];
  if (!policy || !policy.enabled || !features.acquisitionAdapter(input.sourceType)) {
    throw new Error("source_not_enabled");
  }
  const campaign = (await tx.select().from(acquisitionCampaigns)
    .where(eq(acquisitionCampaigns.id, input.campaignId)).limit(1))[0];
  if (!campaign || campaign.modelVersion !== 2) throw new Error("v2_campaign_not_found");
  const normalizedName = normalizeCompanyName(input.company.name);
  if (!normalizedName || !isUsableCompanyName(normalizedName)) throw new Error("invalid_company_identity");
  const domain = normalizeDomain(input.company.domain ?? input.company.website);
  const sourceId = input.company.sourceId?.trim().toLocaleLowerCase("en") || null;
  const country = input.company.country?.trim().toLocaleLowerCase("en") || "global";
  await tx.execute(dsql`SELECT pg_advisory_xact_lock(hashtext(${`source:${input.sourceType}:${input.externalId}`}))`);

  let item = (await tx.select().from(acquisitionSourceItems).where(and(
    eq(acquisitionSourceItems.sourceType, input.sourceType),
    eq(acquisitionSourceItems.externalId, input.externalId),
  )).limit(1))[0];
  if (!item) {
    const id = newId("acqitem");
    await tx.insert(acquisitionSourceItems).values({ id, sourceType: input.sourceType, externalId: input.externalId, canonicalUrl: input.canonicalUrl });
    item = (await tx.select().from(acquisitionSourceItems).where(eq(acquisitionSourceItems.id, id)).limit(1))[0]!;
  }
  const normalizedPayload = {
    ...input.payload,
    companyName: input.company.name,
    normalizedCompanyName: normalizedName,
    companyDomain: domain,
    companySourceId: sourceId,
    companyCountry: input.company.country ?? null,
    companyCity: input.company.city ?? null,
  };
  const payloadHash = sha256Hex(JSON.stringify(normalizedPayload));
  const existingRevision = item.currentRevisionId
    ? (await tx.select().from(acquisitionObservationRevisions).where(eq(acquisitionObservationRevisions.id, item.currentRevisionId)).limit(1))[0]
    : null;
  let kind: "inserted" | "updated" | "duplicate" = existingRevision ? "duplicate" : "inserted";
  let revisionId = existingRevision?.id;
  // The score job's key: the revision, unless the item went back to one it had
  // before — then that key is spent, and the prospect must be scored again.
  let scoreKey: string | undefined;
  if (!existingRevision || existingRevision.payloadHash !== payloadHash) {
    kind = existingRevision ? "updated" : "inserted";
    const revision = await revisionFor(tx, item.id, payloadHash, {
      normalizedPayload,
      sourcePublishedAt: input.sourcePublishedAt ?? null,
      observedAt: input.observedAt,
      language: input.language ?? null,
      geography: input.geography ?? null,
      queryProvenance: input.queryProvenance ?? [],
      rawPayloadHash: input.rawPayloadHash ?? payloadHash,
    });
    revisionId = revision.id;
    if (revision.reused) scoreKey = `${revision.id}:${input.observedAt.getTime()}`;
    await tx.update(acquisitionSourceItems).set({ currentRevisionId: revisionId, canonicalUrl: input.canonicalUrl, updatedAt: new Date() })
      .where(eq(acquisitionSourceItems.id, item.id));
  }
  if (!revisionId) throw new Error("observation_revision_missing");
  if (input.runId) {
    await tx.insert(acquisitionRunObservationRevisions).values({ runId: input.runId, revisionId }).onConflictDoNothing();
  }

  const lookupClaims = [
    domain ? { type: "verified_domain", value: domain } : null,
    sourceId ? { type: `${input.sourceType}_company_id`, value: sourceId } : null,
  ].filter((claim): claim is { type: string; value: string } => Boolean(claim));
  const matchingClaims = lookupClaims.length
    ? await tx.select().from(acquisitionIdentityClaims).where(and(
        eq(acquisitionIdentityClaims.active, true),
        dsql`(${acquisitionIdentityClaims.claimType}, ${acquisitionIdentityClaims.normalizedValue}) IN (${dsql.join(lookupClaims.map((claim) => dsql`(${claim.type}, ${claim.value})`), dsql`, `)})`,
      ))
    : [];
  const prospectIds = [...new Set(matchingClaims.map((claim) => claim.prospectCompanyId))];
  if (prospectIds.length > 1) {
    await tx.update(acquisitionProspectCompanies).set({ identityConfidence: "ambiguous", updatedAt: new Date() })
      .where(inArray(acquisitionProspectCompanies.id, prospectIds));
    throw new Error("ambiguous_company_identity");
  }
  let prospect = prospectIds[0]
    ? (await tx.select().from(acquisitionProspectCompanies).where(eq(acquisitionProspectCompanies.id, prospectIds[0])).limit(1))[0]
    : null;
  if (!prospect) {
    const identityKey = domain ? `domain:${domain}` : sourceId ? `${input.sourceType}-company:${sourceId}` : `name:${normalizedName}:country:${country}`;
    prospect = (await tx.select().from(acquisitionProspectCompanies).where(eq(acquisitionProspectCompanies.identityKey, identityKey)).limit(1))[0];
    if (!prospect) {
      const id = newId("acqco");
      await tx.insert(acquisitionProspectCompanies).values({
        id,
        displayName: input.company.name,
        normalizedName,
        verifiedDomain: domain,
        identityKey,
        identityConfidence: domain || sourceId ? "strong" : "provisional",
        primaryLocation: [input.company.city, input.company.country].filter(Boolean).join(", ") || null,
        firstObservedAt: input.observedAt,
        lastObservedAt: input.observedAt,
        companyId: input.company.crmCompanyId ?? null,
      });
      prospect = (await tx.select().from(acquisitionProspectCompanies).where(eq(acquisitionProspectCompanies.id, id)).limit(1))[0]!;
    }
  }
  if (input.company.crmCompanyId && !prospect.companyId) {
    await tx.update(acquisitionProspectCompanies).set({ companyId: input.company.crmCompanyId, updatedAt: new Date() })
      .where(eq(acquisitionProspectCompanies.id, prospect.id));
  }
  await recordIdentityClaim(tx, { prospectCompanyId: prospect.id, claimType: "company_name", normalizedValue: normalizedName, confidence: "provisional", revisionId }, input.observedAt);
  if (domain) await recordIdentityClaim(tx, { prospectCompanyId: prospect.id, claimType: "verified_domain", normalizedValue: domain, confidence: "strong", revisionId }, input.observedAt);
  if (sourceId) await recordIdentityClaim(tx, { prospectCompanyId: prospect.id, claimType: `${input.sourceType}_company_id`, normalizedValue: sourceId, confidence: "strong", revisionId }, input.observedAt);
  let campaignProspect = (await tx.select().from(acquisitionCampaignProspects).where(and(
    eq(acquisitionCampaignProspects.campaignId, input.campaignId),
    eq(acquisitionCampaignProspects.prospectCompanyId, prospect.id),
  )).limit(1))[0];
  if (!campaignProspect) {
    const id = newId("acqpr");
    await tx.insert(acquisitionCampaignProspects).values({ id, campaignId: input.campaignId, prospectCompanyId: prospect.id, ownerId: campaign.defaultOwnerId });
    campaignProspect = (await tx.select().from(acquisitionCampaignProspects).where(eq(acquisitionCampaignProspects.id, id)).limit(1))[0]!;
  }
  await tx.insert(acquisitionProspectEvidenceRevisions).values({ campaignProspectId: campaignProspect.id, revisionId }).onConflictDoNothing();
  if (kind !== "duplicate") {
    await enqueueJob(tx, "acquisition.score", { campaignProspectId: campaignProspect.id }, { idempotencyKey: `acquisition-score:${campaignProspect.id}:${scoreKey ?? revisionId}` });
  }
  return { kind, revisionId, campaignProspectId: campaignProspect.id };
}

export async function collectFirstPartyEngagementSignals(tx: DbOrTx): Promise<number> {
  const campaignRows = await tx.select({ campaign: acquisitionCampaigns, revision: acquisitionCampaignRevisions })
    .from(acquisitionCampaigns)
    .innerJoin(acquisitionCampaignRevisions, eq(acquisitionCampaignRevisions.id, acquisitionCampaigns.currentRevisionId))
    .where(and(eq(acquisitionCampaigns.enabled, true), eq(acquisitionCampaigns.modelVersion, 2)));
  const eligibleCampaigns = campaignRows.filter(({ revision }) => {
    const config = revision.sourceConfiguration as { sources?: Array<{ sourceType: string; enabled: boolean }> };
    return config.sources?.some((source) => source.sourceType === "crm_engagement" && source.enabled);
  });
  if (eligibleCampaigns.length === 0) return 0;
  const engagementRows = await tx.select({ engagement: companyEngagement, company: companies })
    .from(companyEngagement)
    .innerJoin(companies, eq(companies.id, companyEngagement.companyId))
    .where(dsql`${companyEngagement.score} > 0`);
  let ingested = 0;
  for (const { campaign } of eligibleCampaigns) {
    for (const { engagement, company } of engagementRows) {
      await ingestV2Signal(tx, {
        campaignId: campaign.id,
        sourceType: "crm_engagement",
        externalId: company.id,
        canonicalUrl: `/companies/${company.id}`,
        company: { name: company.name, website: company.website, crmCompanyId: company.id },
        payload: {
          engagementSignal: engagement.inbound90d > 0 ? "inbound email" : "existing relationship",
          messages90d: engagement.messages90d,
          inbound90d: engagement.inbound90d,
          outbound90d: engagement.outbound90d,
          engagementScore: engagement.score,
        },
        sourcePublishedAt: engagement.lastInboundAt ?? engagement.lastOutboundAt ?? engagement.computedAt,
        observedAt: engagement.computedAt,
        language: "en",
        geography: null,
        queryProvenance: [{ kind: "first_party_rollup", campaignRevisionId: campaign.currentRevisionId }],
      });
      ingested += 1;
    }
  }
  return ingested;
}

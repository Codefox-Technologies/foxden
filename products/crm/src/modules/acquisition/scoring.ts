import { normalizeCompanyName } from "@/common/normalize";
import type { AcquisitionScoreExplanation, AcquisitionScoreWeights } from "@/db/schema";
import type { AcquisitionProspectStatus } from "./validation";

export type IdentityConfidence = "provisional" | "corroborated" | "strong" | "ambiguous";

export interface ScoreCampaign {
  searchTerms: string[];
  locations: string[];
  requiredSignals: string[];
  excludedTerms: string[];
  painCategories: string[];
  recencyHours: number;
  scoreWeights: AcquisitionScoreWeights;
  readyThreshold: number;
  reviewThreshold: number;
  dryRun: boolean;
}

interface ScoreEvidence {
  jobTitle: string;
  descriptionExcerpt: string | null;
  location: string;
  publishedAt: Date | null;
}

interface ProspectScore {
  score: number;
  campaignFitScore: number;
  automationPainScore: number;
  hiringIntensityScore: number;
  recencyScore: number;
  identityQualityScore: number;
  matchedTerms: string[];
  excludedTerms: string[];
  explanation: AcquisitionScoreExplanation;
  suggestedStatus: AcquisitionProspectStatus;
}

const GENERIC_COMPANY_NAMES = new Set([
  "company",
  "confidential",
  "confidential company",
  "private company",
  "not specified",
  "unknown",
]);

const TERMINAL_STATUSES = new Set<AcquisitionProspectStatus>([
  "accepted",
  "dismissed",
  "converted",
  "archived",
]);

function normalizeTerm(value: string): string {
  return value.trim().toLocaleLowerCase("en");
}

function includesTerm(text: string, term: string): boolean {
  return text.includes(normalizeTerm(term));
}

function proportionalPoints(maximum: number, matched: number, configured: number): number {
  if (maximum <= 0 || configured <= 0 || matched <= 0) return 0;
  return Math.min(maximum, Math.round((maximum * matched) / configured));
}

export function isUsableCompanyName(name: string): boolean {
  const normalized = normalizeCompanyName(name);
  return Boolean(normalized && normalized.length >= 2 && !GENERIC_COMPANY_NAMES.has(normalized));
}

export function normalizeLinkedInCompanyUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!/(^|\.)linkedin\.com$/i.test(url.hostname) || !/^\/company\/[^/]+\/?$/i.test(url.pathname)) return null;
    url.protocol = "https:";
    url.hostname = "www.linkedin.com";
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/$/, "").toLowerCase();
  } catch {
    return null;
  }
}

export function normalizeLinkedInJobUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (!/(^|\.)linkedin\.com$/i.test(url.hostname)) return null;
    const match = url.pathname.match(/^\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/i);
    if (!match) return null;
    return `https://www.linkedin.com/jobs/view/${match[1]}`;
  } catch {
    return null;
  }
}

export function buildProspectIdentity(input: {
  companyName: string;
  sourceCompanyId?: string | null;
  companyUrl?: string | null;
  location?: string | null;
}): { identityKey: string; normalizedName: string; confidence: IdentityConfidence } | null {
  const normalizedName = normalizeCompanyName(input.companyName);
  if (!normalizedName || !isUsableCompanyName(normalizedName)) return null;

  const sourceCompanyId = input.sourceCompanyId?.trim().toLowerCase();
  if (sourceCompanyId) {
    return {
      identityKey: `linkedin-company:${sourceCompanyId}`,
      normalizedName,
      confidence: "strong",
    };
  }

  const companyUrl = normalizeLinkedInCompanyUrl(input.companyUrl);
  if (companyUrl) {
    return { identityKey: `linkedin-url:${companyUrl}`, normalizedName, confidence: "strong" };
  }

  const geography = (input.location ?? "unknown")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "") || "unknown";
  return {
    identityKey: `name:${normalizedName}:geo:${geography}`,
    normalizedName,
    confidence: "provisional",
  };
}

export function corroboratedConfidence(
  current: IdentityConfidence,
  distinctEvidenceCount: number,
): IdentityConfidence {
  if (current === "strong" || current === "ambiguous") return current;
  return distinctEvidenceCount >= 2 ? "corroborated" : "provisional";
}

export function scoreProspect(
  campaign: ScoreCampaign,
  evidence: ScoreEvidence[],
  identityConfidence: IdentityConfidence,
  now = new Date(),
): ProspectScore {
  const searchable = evidence
    .map((item) => `${item.jobTitle} ${item.descriptionExcerpt ?? ""} ${item.location}`)
    .join(" ")
    .toLocaleLowerCase("en");
  const titleAndDescription = evidence
    .map((item) => `${item.jobTitle} ${item.descriptionExcerpt ?? ""}`)
    .join(" ")
    .toLocaleLowerCase("en");
  const locationText = evidence.map((item) => item.location).join(" ").toLocaleLowerCase("en");

  const roleTerms = [...new Set([...campaign.searchTerms, ...campaign.requiredSignals])];
  const matchedRoleTerms = roleTerms.filter((term) => includesTerm(titleAndDescription, term));
  const matchedLocations = campaign.locations.filter((term) => includesTerm(locationText, term));
  const matchedPainTerms = campaign.painCategories.filter((term) =>
    includesTerm(titleAndDescription, term),
  );
  const excludedTerms = campaign.excludedTerms.filter((term) => includesTerm(searchable, term));
  const hasRequiredSignal =
    campaign.requiredSignals.length === 0 ||
    campaign.requiredSignals.some((term) => includesTerm(titleAndDescription, term));

  const roleMaximum = Math.round(campaign.scoreWeights.campaignFit * (2 / 3));
  const locationMaximum = campaign.scoreWeights.campaignFit - roleMaximum;
  const campaignFitScore =
    proportionalPoints(roleMaximum, matchedRoleTerms.length, Math.max(roleTerms.length, 1)) +
    (campaign.locations.length === 0
      ? locationMaximum
      : proportionalPoints(locationMaximum, matchedLocations.length, campaign.locations.length));

  const automationPainScore = proportionalPoints(
    campaign.scoreWeights.automationPain,
    matchedPainTerms.length,
    campaign.painCategories.length,
  );

  const distinctOpeningCount = new Set(
    evidence.map((item) => `${item.jobTitle.trim().toLowerCase()}|${item.publishedAt?.toISOString() ?? ""}`),
  ).size;
  const intensityRatio =
    distinctOpeningCount >= 4
      ? 1
      : distinctOpeningCount === 3
        ? 0.8
        : distinctOpeningCount === 2
          ? 0.6
          : distinctOpeningCount === 1
            ? 0.25
            : 0;
  const hiringIntensityScore = Math.round(campaign.scoreWeights.hiringIntensity * intensityRatio);

  const newestPublishedAt = evidence.reduce<Date | null>((latest, item) => {
    if (!item.publishedAt) return latest;
    return !latest || item.publishedAt > latest ? item.publishedAt : latest;
  }, null);
  const ageHours = newestPublishedAt
    ? Math.max(0, (now.getTime() - newestPublishedAt.getTime()) / 3_600_000)
    : Number.POSITIVE_INFINITY;
  const recencyRatio = ageHours <= 24 ? 1 : ageHours <= 72 ? 2 / 3 : ageHours <= 168 ? 1 / 3 : 0;
  const recencyScore = Math.round(campaign.scoreWeights.recency * recencyRatio);

  const identityRatio =
    identityConfidence === "strong"
      ? 1
      : identityConfidence === "corroborated"
        ? 0.7
        : identityConfidence === "provisional"
          ? 0.4
          : 0;
  const identityQualityScore = Math.round(campaign.scoreWeights.identityQuality * identityRatio);

  const matchedTerms = [...new Set([...matchedRoleTerms, ...matchedLocations, ...matchedPainTerms])];
  const hardExclusions = [...excludedTerms];
  if (!hasRequiredSignal) hardExclusions.push("missing-required-signal");
  const score = Math.min(
    100,
    campaignFitScore +
      automationPainScore +
      hiringIntensityScore +
      recencyScore +
      identityQualityScore,
  );

  let suggestedStatus: AcquisitionProspectStatus;
  if (hardExclusions.length > 0) suggestedStatus = "rejected";
  else if (identityConfidence === "ambiguous") suggestedStatus = "needs_review";
  else if (score >= campaign.readyThreshold) suggestedStatus = campaign.dryRun ? "queued" : "action_ready";
  else if (score >= campaign.reviewThreshold) suggestedStatus = "needs_review";
  else suggestedStatus = "rejected";

  const components = {
    campaignFit: campaignFitScore,
    automationPain: automationPainScore,
    hiringIntensity: hiringIntensityScore,
    recency: recencyScore,
    identityQuality: identityQualityScore,
  };
  const explanation: AcquisitionScoreExplanation = {
    components,
    matchedRules: matchedTerms,
    excludedRules: hardExclusions,
    evidenceCount: evidence.length,
    newestEvidenceAt: newestPublishedAt?.toISOString() ?? null,
    identityReason: identityConfidence,
  };

  return {
    score,
    campaignFitScore,
    automationPainScore,
    hiringIntensityScore,
    recencyScore,
    identityQualityScore,
    matchedTerms,
    excludedTerms: hardExclusions,
    explanation,
    suggestedStatus,
  };
}

export function canTransitionProspect(
  from: AcquisitionProspectStatus,
  to: AcquisitionProspectStatus,
  opts: { rejectionOverrideReason?: string } = {},
): { ok: true } | { ok: false; reason: string } {
  if (from === to) return { ok: false, reason: "Prospect is already in that status" };
  if (from === "converted" || from === "archived") {
    return { ok: false, reason: "Terminal prospect status cannot be changed" };
  }
  if (to === "converted" && from !== "accepted") {
    return { ok: false, reason: "Only an accepted prospect can be converted" };
  }
  if (to === "accepted" && from === "rejected" && !opts.rejectionOverrideReason?.trim()) {
    return { ok: false, reason: "Accepting a rejected prospect requires an override reason" };
  }
  if (TERMINAL_STATUSES.has(from) && to !== "archived" && !(from === "accepted" && to === "converted")) {
    return { ok: false, reason: "Manual prospect decision cannot be automatically reversed" };
  }
  return { ok: true };
}

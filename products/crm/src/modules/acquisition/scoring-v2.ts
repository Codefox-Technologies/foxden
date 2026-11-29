import type { AcquisitionSignalPack } from "./sectors";
import type { AcquisitionProspectStatus } from "./validation";
import type { IdentityConfidence } from "./scoring";

interface V2Evidence {
  revisionId: string;
  sourceType: string;
  payload: Record<string, unknown>;
  publishedAt: Date | null;
  observedAt: Date;
}

interface SignalContribution {
  family: string;
  packKey: string;
  conceptKey: string;
  points: number;
  evidenceRevisionIds: string[];
  matchedTerms: string[];
}

interface V2ScoreResult {
  eligibilityStatus: "eligible" | "ineligible";
  identityGateStatus: "passed" | "review" | "blocked";
  commercialPriority: number;
  freshnessStatus: "current" | "aging" | "stale";
  contributions: SignalContribution[];
  exclusions: string[];
  suggestedStatus: AcquisitionProspectStatus;
  expiresAt: Date;
}

interface V2Policy {
  /** The revision's own packs (PART-01), in the order they were written. */
  signalPacks: readonly AcquisitionSignalPack[];
  weights: {
    accountFit: number;
    painIntent: number;
    timingMomentum: number;
    technicalFit: number;
    engagement: number;
  };
  readyThreshold: number;
  reviewThreshold: number;
  dryRun: boolean;
  maximumEvidenceAgeDays: number;
  minimumIdentityConfidence: "corroborated" | "strong";
  requiredGroups?: string[][];
  anyGroups?: string[][];
  excludedGroups?: string[][];
}

function normalizedText(payload: Record<string, unknown>): string {
  return JSON.stringify(payload)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("en");
}

function termPattern(term: string): RegExp {
  const normalized = term.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase("en");
  const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "iu");
}

function matches(text: string, term: string): boolean {
  return termPattern(term).test(text);
}

function groupMatches(text: string, group: string[]): boolean {
  return group.every((term) => matches(text, term));
}

function identityGate(
  confidence: IdentityConfidence,
  minimum: "corroborated" | "strong",
): "passed" | "review" | "blocked" {
  if (confidence === "ambiguous") return "blocked";
  if (confidence === "strong") return "passed";
  if (minimum === "corroborated" && confidence === "corroborated") return "passed";
  return "review";
}

export function scoreProspectV2(
  policy: V2Policy,
  evidence: V2Evidence[],
  confidence: IdentityConfidence,
  now = new Date(),
): V2ScoreResult {
  const evidenceText = evidence.map((item) => ({ item, text: normalizedText(item.payload) }));
  const allText = evidenceText.map(({ text }) => text).join(" ");
  const exclusions: string[] = [];
  for (const group of policy.requiredGroups ?? []) {
    if (!groupMatches(allText, group)) exclusions.push(`missing_all:${group.join("+")}`);
  }
  if ((policy.anyGroups?.length ?? 0) > 0 && !policy.anyGroups!.some((group) => group.some((term) => matches(allText, term)))) {
    exclusions.push("missing_any_group");
  }
  for (const group of policy.excludedGroups ?? []) {
    if (group.some((term) => matches(allText, term))) exclusions.push(`excluded:${group.join("|")}`);
  }

  const selectedPacks = policy.signalPacks;
  const contributions: SignalContribution[] = [];
  const rawFamilyPoints = new Map<string, number>();
  const familyMaximums = new Map<string, number>();
  for (const pack of selectedPacks) {
    for (const concept of pack.concepts) {
      const matchingEvidence = evidenceText.filter(({ text }) => concept.terms.some((term) => matches(text, term)));
      const matchedTerms = concept.terms.filter((term) => matchingEvidence.some(({ text }) => matches(text, term)));
      if (concept.negative && matchingEvidence.length > 0) {
        exclusions.push(`negative_fit:${concept.key}`);
        continue;
      }
      const family = pack.family;
      familyMaximums.set(family, (familyMaximums.get(family) ?? 0) + concept.maximumPoints);
      if (matchingEvidence.length === 0 || concept.maximumPoints === 0) continue;
      const points = Math.min(concept.maximumPoints, Math.round(concept.maximumPoints * (0.7 + 0.3 * Math.min(1, matchingEvidence.length / 2))));
      rawFamilyPoints.set(family, (rawFamilyPoints.get(family) ?? 0) + points);
      contributions.push({
        family,
        packKey: pack.key,
        conceptKey: concept.key,
        points,
        evidenceRevisionIds: matchingEvidence.map(({ item }) => item.revisionId),
        matchedTerms,
      });
    }
  }

  const newestAt = evidence.reduce<Date | null>((latest, item) => {
    const candidate = item.publishedAt ?? item.observedAt;
    return !latest || candidate > latest ? candidate : latest;
  }, null);
  const ageDays = newestAt ? Math.max(0, (now.getTime() - newestAt.getTime()) / 86_400_000) : Number.POSITIVE_INFINITY;
  const freshnessRatio = Number.isFinite(ageDays)
    ? Math.max(0, Math.exp(-Math.LN2 * ageDays / Math.max(1, policy.maximumEvidenceAgeDays / 2)))
    : 0;
  const freshnessStatus = ageDays > policy.maximumEvidenceAgeDays
    ? "stale"
    : ageDays > policy.maximumEvidenceAgeDays * 0.6 ? "aging" : "current";

  const weights: Record<string, number> = {
    account_fit: policy.weights.accountFit,
    pain_intent: policy.weights.painIntent,
    timing_momentum: policy.weights.timingMomentum,
    technical_fit: policy.weights.technicalFit,
    engagement: policy.weights.engagement,
  };
  let commercialPriority = 0;
  for (const [family, weight] of Object.entries(weights)) {
    const raw = rawFamilyPoints.get(family) ?? 0;
    const maximum = familyMaximums.get(family) ?? 0;
    commercialPriority += maximum > 0 ? Math.round(weight * Math.min(1, raw / maximum)) : 0;
  }
  commercialPriority = Math.min(100, Math.round(commercialPriority * freshnessRatio));

  const eligibilityStatus = exclusions.length > 0 || freshnessStatus === "stale" ? "ineligible" : "eligible";
  const identityGateStatus = identityGate(confidence, policy.minimumIdentityConfidence);
  let suggestedStatus: AcquisitionProspectStatus;
  if (eligibilityStatus === "ineligible") suggestedStatus = "rejected";
  else if (identityGateStatus !== "passed") suggestedStatus = "needs_review";
  else if (commercialPriority >= policy.readyThreshold) suggestedStatus = policy.dryRun ? "queued" : "action_ready";
  else if (commercialPriority >= policy.reviewThreshold) suggestedStatus = "needs_review";
  else suggestedStatus = "rejected";

  const expiresAt = newestAt
    ? new Date(newestAt.getTime() + policy.maximumEvidenceAgeDays * 86_400_000)
    : now;
  return {
    eligibilityStatus,
    identityGateStatus,
    commercialPriority,
    freshnessStatus,
    contributions,
    exclusions: [...new Set(exclusions)],
    suggestedStatus,
    expiresAt,
  };
}

/**
 * Legacy identifiers remain readable while V1 campaign rows are retained.
 * They intentionally have no keyword catalog: new targeting uses signal packs.
 */
export const ACQUISITION_SECTOR_KEYS = [
  "construction_btp",
  "retail_distribution",
  "industrial_production",
  "transport_logistics",
  "hospitality_food_service",
  "real_estate",
  "healthcare",
  "professional_admin_services",
  "technology_software_digital",
  "banking_finance_insurance",
  "education_training",
  "energy_oil_gas_utilities",
  "agriculture_agrifood",
  "automotive_maintenance",
  "telecommunications",
  "security_cleaning_facility",
  "marketing_communications_ecommerce",
  "consulting_legal_specialized",
  "textile_apparel",
  "beauty_personal_care",
  "environment_waste_water",
  "public_sector",
  "media_creative",
  "import_export_international_trade",
] as const;

export interface AcquisitionSignalConcept {
  key: string;
  label: string;
  terms: readonly string[];
  maximumPoints: number;
  negative?: boolean;
}

export const SIGNAL_PACK_FAMILIES = ["account_fit", "pain_intent", "timing_momentum", "technical_fit", "engagement", "eligibility"] as const;

/**
 * What a campaign scores a prospect against (configuration plan, Later,
 * PART-01): its own data, held on each revision of the campaign and edited on
 * the campaign form, never a catalogue in code. Migration 0191 wrote the packs
 * every campaign had picked from the old catalogue onto its revisions.
 */
export interface AcquisitionSignalPack {
  key: string;
  label: string;
  description: string;
  family: (typeof SIGNAL_PACK_FAMILIES)[number];
  /** The LinkedIn jobs source searches job posts for this pack's terms. */
  searchesJobs?: boolean;
  concepts: readonly AcquisitionSignalConcept[];
}

/**
 * True when a campaign's job posts source is on but none of its packs gives it terms (`searchesJobs`, off by default
 * on purpose: a pack about the stack would match every company hiring for it). Its runs then search nothing and find
 * nothing, which the campaign used to leave unsaid (soft-launch test). `sourceConfiguration` is a revision's.
 */
export function searchesNoJobPosts(packs: readonly unknown[] | null, sourceConfiguration: unknown): boolean {
  const sources = (sourceConfiguration as { sources?: { sourceType?: string; enabled?: boolean }[] } | null)?.sources ?? [];
  if (!sources.some((source) => source.sourceType === "linkedin_jobs" && source.enabled !== false)) return false;
  return !(packs ?? []).some((pack) => typeof pack === "object" && pack !== null && (pack as AcquisitionSignalPack).searchesJobs === true);
}

/**
 * A stored score contribution as a person reads it: "Stack fit · Web stack",
 * not the keys it was saved under, from the packs of the revision that scored
 * it. A pack or concept since dropped shows its stored key, so an old
 * evaluation stays readable.
 */
export function signalContributionLabel(packs: readonly AcquisitionSignalPack[], packKey: string, conceptKey: string): string {
  const pack = packs.find((p) => p.key === packKey);
  const concept = pack?.concepts.find((c) => c.key === conceptKey);
  return `${pack?.label ?? packKey} · ${concept?.label ?? conceptKey}`;
}

export function normalizeAcquisitionKeyword(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase("en");
}


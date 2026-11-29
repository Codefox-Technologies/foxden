import type { CompanyUpdate } from "@/modules/companies/validation";
import type { HeadcountBand } from "@/modules/settings/picklists";
import type { LushaCompany } from "./types";

// Pure Lusha-company → CRM-company mapping (no DB/env), so it's unit-testable.

const blank = (v: string | null | undefined) => !v || v.trim() === "";

/**
 * A headcount's size band: the team's band with the highest "From
 * (employees)" at or below it (PLAT-16, `companySizeBands`), or undefined when
 * no band starts that low, or none has a headcount, so nothing is guessed.
 */
function bandForHeadcount(n: number, bands: readonly HeadcountBand[]): string | undefined {
  let best: HeadcountBand | undefined;
  for (const band of bands) if (band.minHeadcount <= n && (!best || band.minHeadcount > best.minHeadcount)) best = band;
  return best?.value;
}

/** Map Lusha's headcount to the team's size band (uses exact count, else the range min). */
export function mapCompanySize(ec: LushaCompany["employeeCount"], bands: readonly HeadcountBand[]): string | undefined {
  const n = ec?.exact ?? ec?.min;
  if (n == null) return undefined;
  return bandForHeadcount(n, bands);
}

/**
 * Map LinkedIn's company-size label to the team's band, using the range's LOWER bound —
 * "501-1K employees" → 501 → mid_market, "10K+ employees" → 10000 →
 * large_enterprise, "2-10 employees" → micro_sme. Returns undefined for anything
 * unparseable (the band is then left blank rather than guessed).
 */
export function parseLinkedinSize(label: string | null | undefined, bands: readonly HeadcountBand[]): string | undefined {
  if (!label) return undefined;
  const m = label.replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*([KM])?/i);
  if (!m) return undefined;
  const mult = m[2] ? (m[2].toUpperCase() === "M" ? 1_000_000 : 1_000) : 1;
  const n = Number(m[1]) * mult;
  return Number.isFinite(n) ? bandForHeadcount(n, bands) : undefined;
}

export interface ExistingCompanyFields {
  website: string | null;
  phone: string | null;
  linkedinUrl: string | null;
  vertical: string | null;
  companySize: string | null;
  location: string | null;
}

/**
 * Fold a Lusha company hit into a fill-blanks patch — same rule as contact
 * enrichment: only fill what's empty, never overwrite a value a human entered.
 */
export function mapCompanyToPatch(
  c: LushaCompany,
  existing: ExistingCompanyFields,
  bands: readonly HeadcountBand[],
): { patch: CompanyUpdate; filled: string[] } {
  const patch: CompanyUpdate = {};
  const filled: string[] = [];

  const website =
    c.homepageUrl ?? (c.domain ? `https://${c.domain.replace(/^www\./, "")}` : undefined);
  if (blank(existing.website) && website) {
    patch.website = website;
    filled.push("website");
  }
  const phone = c.phones?.find((p) => p.number)?.number;
  if (blank(existing.phone) && phone) {
    patch.phone = phone;
    filled.push("phone");
  }
  const linkedin = c.socialLinks?.linkedin;
  if (blank(existing.linkedinUrl) && linkedin) {
    patch.linkedinUrl = linkedin;
    filled.push("LinkedIn");
  }
  if (blank(existing.vertical) && c.industry) {
    patch.vertical = c.industry;
    filled.push("industry");
  }
  const size = mapCompanySize(c.employeeCount, bands);
  if (blank(existing.companySize) && size) {
    patch.companySize = size;
    filled.push("company size");
  }
  const country = c.location?.country;
  if (blank(existing.location) && country) {
    patch.location = country;
    filled.push("location");
  }
  return { patch, filled };
}

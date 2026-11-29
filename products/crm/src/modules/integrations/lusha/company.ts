import { db } from "@/db/client";
import { domainFromWebsite } from "./capture-util";
import type { LushaFailureReason } from "./types";
import { recordActivity } from "@/modules/activities/service";
import { getCompanyDetail } from "@/modules/companies/repository";
import { updateCompany } from "@/modules/companies/service";
import { type LushaCompanyQuery, enrichCompanyLusha } from "./client";
import { mapCompanyToPatch } from "./company-mapping";
import { companySizeBands } from "@/modules/settings/picklists";

type EnrichCompanyResult =
  | { ok: true; filled: string[]; creditsCharged: number }
  | {
      ok: false;
      reason: "no_company" | LushaFailureReason;
      detail?: string;
    };

/**
 * Enrich one CRM company from Lusha (fills blank website / phone / LinkedIn /
 * industry / size / location). Looks up by the company's website domain, else its
 * name. The Lusha call is outside the transaction; only the DB writes are
 * transactional. Reuses `updateCompany` (validation + audit).
 */
export async function enrichCompany(input: {
  companyId: string;
  actorUserId: string;
}): Promise<EnrichCompanyResult> {
  const detail = await getCompanyDetail(db, input.companyId);
  if (!detail) return { ok: false, reason: "no_company" };
  const c = detail.company;

  const domain = domainFromWebsite(c.website);
  const query: LushaCompanyQuery | null = domain ? { domain } : c.name ? { name: c.name } : null;
  if (!query) return { ok: false, reason: "no_identity" };

  const outcome = await enrichCompanyLusha(query);
  if (!outcome.ok) return { ok: false, reason: outcome.reason, detail: outcome.detail };

  const { patch, filled } = mapCompanyToPatch(outcome.company, {
    website: c.website,
    phone: c.phone,
    linkedinUrl: c.linkedinUrl,
    vertical: c.vertical,
    companySize: c.companySize,
    location: c.location,
  }, await companySizeBands(db));

  await db.transaction(async (tx) => {
    if (Object.keys(patch).length > 0) {
      await updateCompany(tx, c.id, patch, input.actorUserId);
    }
    await recordActivity(tx, {
      kind: "system",
      subjectType: "company",
      subjectId: c.id,
      actorUserId: input.actorUserId,
      title: `Enriched from Lusha: ${
        filled.length > 0 ? `filled ${filled.join(", ")}` : "no new fields"
      } · ${outcome.creditsCharged} credit${outcome.creditsCharged === 1 ? "" : "s"}`,
    });
  });

  return { ok: true, filled, creditsCharged: outcome.creditsCharged };
}

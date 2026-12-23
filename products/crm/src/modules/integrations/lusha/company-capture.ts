import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { companies } from "@/db/schema";
import { normalizeCompanyName } from "@/common/normalize";
import { findCompanyByLinkedin } from "@/modules/companies/repository";
import { findCompanyByNormalizedName } from "@/modules/contacts/repository";
import { findOrCreateCompany } from "@/modules/contacts/service";
import { updateCompany } from "@/modules/companies/service";
import type { CompanyUpdate } from "@/modules/companies/validation";
import { enrichCompany } from "./company";
import { parseLinkedinSize } from "./company-mapping";
import { companySizeBands, type HeadcountBand } from "@/modules/settings/picklists";
import { cap } from "./capture-util";
import { canonicalLinkedin, isLinkedinCompanyUrl } from "./linkedin-url";

/** As scraped by the extension: every field is untrusted. */
interface CapturedCompany {
  url: string;
  name?: string;
  industry?: string;
  location?: string;
  /** LinkedIn's raw label ("501-1K employees"). */
  size?: string;
  website?: string;
  tagline?: string;
  about?: string;
  /**
   * Provider ids the extension already asked, hit or miss. With "lusha" here the server-side enrich is
   * skipped: it would charge again.
   */
  providers?: string[];
}

type CompanyCaptureInput = CapturedCompany & { actorUserId: string };

type CompanyCaptureResult =
  | { ok: true; alreadyExisted: true; companyId: string; filled: string[] }
  | {
      ok: true;
      alreadyExisted: false;
      companyId: string;
      enriched: boolean;
      filled: string[];
      creditsCharged: number;
      enrichNote?: string;
    }
  | { ok: false; reason: "invalid_url" | "no_name" };

const blank = (v: string | null | undefined) => !v || v.trim() === "";

/** For a row just inserted, or a lost read. */
const EMPTY_COMPANY = {
  website: null,
  notes: null,
  linkedinUrl: null,
  vertical: null,
  companySize: null,
  location: null,
} as const;


function composeNotes(input: CompanyCaptureInput): string | undefined {
  return cap([cap(input.tagline, 300), cap(input.about, 4000)].filter(Boolean).join("\n\n"), 8000);
}

/** Never overwrites what is already there. */
function fillPatch(
  input: CompanyCaptureInput,
  existing: {
    website: string | null;
    notes: string | null;
    linkedinUrl: string | null;
    vertical: string | null;
    companySize: string | null;
    location: string | null;
  },
  linkedinUrl: string,
  bands: readonly HeadcountBand[],
): { patch: CompanyUpdate; filled: string[] } {
  const patch: CompanyUpdate = {};
  const filled: string[] = [];
  const add = <K extends keyof CompanyUpdate>(k: K, v: CompanyUpdate[K], label: string) => {
    patch[k] = v;
    filled.push(label);
  };

  if (blank(existing.linkedinUrl)) add("linkedinUrl", linkedinUrl, "LinkedIn");
  const website = cap(input.website, 500);
  if (blank(existing.website) && website) add("website", website, "website");
  const vertical = cap(input.industry, 120);
  if (blank(existing.vertical) && vertical) add("vertical", vertical, "industry");
  const location = cap(input.location, 120);
  if (blank(existing.location) && location) add("location", location, "location");
  const size = parseLinkedinSize(input.size, bands);
  if (blank(existing.companySize) && size) add("companySize", size, "size");
  const notes = composeNotes(input);
  if (blank(existing.notes) && notes) add("notes", notes, "notes");

  return { patch, filled };
}

/**
 * Dedups by the canonical LinkedIn URL, then by normalized name, because most rows were made from a lead's
 * typed company name and have no URL. The scraped website is saved before enriching, because the
 * enrichment looks up by it.
 */
export async function captureCompanyFromLinkedin(
  input: CompanyCaptureInput,
): Promise<CompanyCaptureResult> {
  if (!isLinkedinCompanyUrl(input.url)) return { ok: false, reason: "invalid_url" };
  const linkedinUrl = canonicalLinkedin(input.url);
  const name = cap(input.name, 200);
  if (!name) return { ok: false, reason: "no_name" };
  const bands = await companySizeBands(db);

  // 1. Known by LinkedIn URL: fill blanks only, no credits.
  const byUrl = await findCompanyByLinkedin(db, linkedinUrl);
  if (byUrl) {
    const { patch, filled } = fillPatch(input, byUrl, linkedinUrl, bands);
    if (filled.length > 0) {
      await db.transaction((tx) => updateCompany(tx, byUrl.id, patch, input.actorUserId));
    }
    return { ok: true, alreadyExisted: true, companyId: byUrl.id, filled };
  }

  // 2. Known by name: fill blanks and stamp the LinkedIn URL, so the next capture stops above.
  const normalized = normalizeCompanyName(name);
  const byName = normalized ? await findCompanyByNormalizedName(db, normalized) : null;
  if (byName) {
    const { patch, filled } = fillPatch(input, byName, linkedinUrl, bands);
    if (filled.length > 0) {
      await db.transaction((tx) => updateCompany(tx, byName.id, patch, input.actorUserId));
    }
    return { ok: true, alreadyExisted: true, companyId: byName.id, filled };
  }

  // 3. New: create it from the scrape, then enrich.
  const companyId = await db.transaction(async (tx) => {
    const id = await findOrCreateCompany(tx, name, { website: cap(input.website, 500) ?? null });
    // findOrCreateCompany looks the name up again inside the transaction and can return a row created since
    // the check above. Patch against the real row, so a live company is only ever filled, not overwritten.
    const [row] = await tx.select().from(companies).where(eq(companies.id, id)).limit(1);
    const { patch } = fillPatch(input, row ?? EMPTY_COMPANY, linkedinUrl, bands);
    if (Object.keys(patch).length > 0) await updateCompany(tx, id, patch, input.actorUserId);
    return id;
  });

  // The extension already asked Lusha on the same account: asking again would charge again.
  if (input.providers?.includes("lusha")) {
    return {
      ok: true,
      alreadyExisted: false,
      companyId,
      enriched: false,
      filled: [],
      creditsCharged: 0,
      enrichNote: "extension",
    };
  }

  // A Lusha miss leaves the company intact rather than failing the capture.
  try {
    const enriched = await enrichCompany({ companyId, actorUserId: input.actorUserId });
    if (enriched.ok) {
      return {
        ok: true,
        alreadyExisted: false,
        companyId,
        enriched: true,
        filled: enriched.filled,
        creditsCharged: enriched.creditsCharged,
      };
    }
    return {
      ok: true,
      alreadyExisted: false,
      companyId,
      enriched: false,
      filled: [],
      creditsCharged: 0,
      enrichNote: enriched.reason,
    };
  } catch (e) {
    return {
      ok: true,
      alreadyExisted: false,
      companyId,
      enriched: false,
      filled: [],
      creditsCharged: 0,
      enrichNote: e instanceof Error ? e.message : "enrich failed",
    };
  }
}

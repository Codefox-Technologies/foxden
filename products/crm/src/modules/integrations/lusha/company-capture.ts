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

/** A LinkedIn company page as scraped by the extension (all fields untrusted). */
interface CapturedCompany {
  url: string;
  name?: string;
  industry?: string;
  location?: string;
  /** LinkedIn's raw size label, e.g. "501-1K employees" — parsed to a band here. */
  size?: string;
  website?: string;
  tagline?: string;
  about?: string;
  /** Provider ids the extension definitively consulted (hit or miss). "lusha"
   * present ⇒ skip the server-side Lusha enrich — it would charge again. */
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

/** Fallback "nothing is set yet" snapshot (a row we just inserted, or a lost read). */
const EMPTY_COMPANY = {
  website: null,
  notes: null,
  linkedinUrl: null,
  vertical: null,
  companySize: null,
  location: null,
} as const;

export { isLinkedinCompanyUrl } from "./linkedin-url";

/** Tagline + overview → the company's notes blob (capped). */
function composeNotes(input: CompanyCaptureInput): string | undefined {
  return cap([cap(input.tagline, 300), cap(input.about, 4000)].filter(Boolean).join("\n\n"), 8000);
}

/** Fill-blanks patch from the scrape — never overwrites what's already there. */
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
 * Capture a LinkedIn COMPANY page into the CRM as a Company. Mirrors the person
 * capture: dedup first (canonical LinkedIn URL, then normalized name — most
 * existing rows were auto-created from a lead's typed company name and have no
 * LinkedIn URL, so the name fallback stops us duplicating a known account and
 * stamps the URL on for next time), otherwise create it pre-filled with the
 * scrape and enrich from Lusha. Enrichment queries by website domain (or name),
 * which is why the scraped website is persisted BEFORE enriching.
 */
export async function captureCompanyFromLinkedin(
  input: CompanyCaptureInput,
): Promise<CompanyCaptureResult> {
  if (!isLinkedinCompanyUrl(input.url)) return { ok: false, reason: "invalid_url" };
  const linkedinUrl = canonicalLinkedin(input.url); // bounded to 300 at the chokepoint
  const name = cap(input.name, 200);
  if (!name) return { ok: false, reason: "no_name" };
  // The team's size bands, by the headcount each starts from (PLAT-16).
  const bands = await companySizeBands(db);

  // 1. Known by LinkedIn URL → fill blanks only, no duplicate, no credits.
  const byUrl = await findCompanyByLinkedin(db, linkedinUrl);
  if (byUrl) {
    const { patch, filled } = fillPatch(input, byUrl, linkedinUrl, bands);
    if (filled.length > 0) {
      await db.transaction((tx) => updateCompany(tx, byUrl.id, patch, input.actorUserId));
    }
    return { ok: true, alreadyExisted: true, companyId: byUrl.id, filled };
  }

  // 2. Known by name (the common case — created from a lead's company) → fill
  //    blanks and stamp the LinkedIn URL so the next capture short-circuits above.
  const normalized = normalizeCompanyName(name);
  const byName = normalized ? await findCompanyByNormalizedName(db, normalized) : null;
  if (byName) {
    const { patch, filled } = fillPatch(input, byName, linkedinUrl, bands);
    if (filled.length > 0) {
      await db.transaction((tx) => updateCompany(tx, byName.id, patch, input.actorUserId));
    }
    return { ok: true, alreadyExisted: true, companyId: byName.id, filled };
  }

  // 3. New company — create it pre-filled from the scrape, then enrich.
  const companyId = await db.transaction(async (tx) => {
    const id = await findOrCreateCompany(tx, name, { website: cap(input.website, 500) ?? null });
    // Re-read the row rather than assuming it was inserted: findOrCreateCompany
    // re-runs the normalized-name lookup inside the transaction, so it can return a
    // row created between our check above and here. Patching against the REAL row
    // keeps this fill-blanks either way instead of overwriting a live company.
    const [row] = await tx.select().from(companies).where(eq(companies.id, id)).limit(1);
    const { patch } = fillPatch(input, row ?? EMPTY_COMPANY, linkedinUrl, bands);
    if (Object.keys(patch).length > 0) await updateCompany(tx, id, patch, input.actorUserId);
    return id;
  });

  // The extension already asked Lusha with its own key → a server re-ask would
  // charge the same account again for the same answer. The company above already
  // carries everything the panel found.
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

  // Enrich by the persisted website/name. Degrade gracefully — a Lusha miss leaves
  // the pre-filled company intact rather than failing the capture.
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

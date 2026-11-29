import { normalizeEmail, normalizePhone } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import {
  findByNormalizedIdentity,
  findContactsByNameInCompanies,
  findMatchingCompanyIds,
  getCompanyMatchThreshold,
} from "./repository";

/** Why a record was judged a duplicate (for the audit trail + import report). */
export type DuplicateReason = "email" | "mobile" | "person_company";

interface DuplicateMatch {
  contactId: string;
  name: string;
  reason: DuplicateReason;
}

/**
 * The identity verdict for a would-be new contact:
 *  - `reject`: a hard duplicate — refuse unless the caller overrides.
 *  - `flag`:   same name at the same company, but email AND mobile both conflict
 *              — two real people can share a name at one employer, so allow it
 *              through, noted.
 *  - `ok`:     a genuinely new person.
 */
type DuplicateVerdict =
  | { verdict: "reject"; match: DuplicateMatch }
  | { verdict: "flag"; contactId: string; name: string }
  | { verdict: "ok" };

/** Thrown by createOrMergeContact in reject mode when a hard duplicate is hit
 * and the caller did not override. Carries the matched record for the report. */
export class DuplicateContactError extends Error {
  constructor(readonly match: DuplicateMatch) {
    super(`duplicate of contact ${match.contactId} (${match.reason})`);
    this.name = "DuplicateContactError";
  }
}

/** One skipped row of an import report: the row, what it was, and the existing
 * record it matched (with a link the UI resolves to /contacts/{matchedId}). */
export interface SkippedDuplicate {
  row: number;
  name: string;
  company: string | null;
  matchedId: string;
  matchedName: string;
  reason: DuplicateReason;
}

/**
 * Turn a caught error into a SkippedDuplicate report row, or null when it is not
 * a duplicate error (the caller rethrows those). `rowIndex` is 0-based; the
 * report shows it 1-based.
 */
export function asDuplicate(
  err: unknown,
  rowIndex: number,
  name: string,
  company: string | null,
): SkippedDuplicate | null {
  if (err instanceof DuplicateContactError) {
    return {
      row: rowIndex + 1,
      name,
      company,
      matchedId: err.match.contactId,
      matchedName: err.match.name,
      reason: err.match.reason,
    };
  }
  return null;
}

const displayName = (c: { firstName: string; lastName: string | null }) =>
  `${c.firstName} ${c.lastName ?? ""}`.trim();

interface DuplicateProbeInput {
  firstName: string;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
  companyName?: string | null;
}

/**
 * Identity is a person AND a company together. Reject on the strongest
 * identifiers first (same email, or same mobile), then on same person + a
 * fuzzy-matching company. The same name at a different company is a different
 * person. phone_hq / phone_direct are NEVER consulted — only phone (mobile) is
 * an identity signal (HQ is a shared switchboard).
 */
export async function findDuplicate(
  db: DbOrTx,
  input: DuplicateProbeInput,
  opts: { threshold?: number } = {},
): Promise<DuplicateVerdict> {
  const normalizedEmail = normalizeEmail(input.email);
  const normalizedPhone = normalizePhone(input.phone);

  // Strongest identifiers: same email or same mobile.
  const idMatch = await findByNormalizedIdentity(db, normalizedEmail, normalizedPhone);
  if (idMatch) {
    const reason: DuplicateReason =
      normalizedEmail && idMatch.normalizedEmail === normalizedEmail ? "email" : "mobile";
    return { verdict: "reject", match: { contactId: idMatch.id, name: displayName(idMatch), reason } };
  }

  // Person + company. Needs a name and a company that resolves to existing rows.
  const first = input.firstName.trim().toLowerCase();
  const last = (input.lastName ?? "").trim().toLowerCase();
  if (!first || !input.companyName) return { verdict: "ok" };

  const threshold = opts.threshold ?? (await getCompanyMatchThreshold(db));
  const companyIds = await findMatchingCompanyIds(db, input.companyName, threshold);
  if (companyIds.length === 0) return { verdict: "ok" };

  const sameName = await findContactsByNameInCompanies(db, first, last, companyIds);
  if (sameName.length === 0) return { verdict: "ok" };

  // A same-name colleague only counts as a DIFFERENT person when both email and
  // mobile actively conflict (both sides present and differing). Otherwise it is
  // presumed the same person → reject.
  for (const cand of sameName) {
    const emailConflict =
      !!normalizedEmail && !!cand.normalizedEmail && normalizedEmail !== cand.normalizedEmail;
    const mobileConflict =
      !!normalizedPhone && !!cand.normalizedPhone && normalizedPhone !== cand.normalizedPhone;
    if (emailConflict && mobileConflict) continue; // likely a different person
    return {
      verdict: "reject",
      match: { contactId: cand.id, name: displayName(cand), reason: "person_company" },
    };
  }

  // Every same-name candidate had both identifiers conflicting → allow, flagged.
  return { verdict: "flag", contactId: sameName[0]!.id, name: displayName(sameName[0]!) };
}

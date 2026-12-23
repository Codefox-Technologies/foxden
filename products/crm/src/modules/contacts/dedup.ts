import { normalizeEmail, normalizePhone } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import {
  findByNormalizedIdentity,
  findContactsByNameInCompanies,
  findMatchingCompanyIds,
  getCompanyMatchThreshold,
} from "./repository";

type DuplicateReason = "email" | "mobile" | "person_company";

interface DuplicateMatch {
  contactId: string;
  name: string;
  reason: DuplicateReason;
}

/**
 * - `reject`: a hard duplicate, refused unless the caller overrides.
 * - `flag`: same name at the same company, but email AND mobile both conflict: allowed, noted.
 * - `ok`: a genuinely new person.
 */
type DuplicateVerdict =
  | { verdict: "reject"; match: DuplicateMatch }
  | { verdict: "flag"; contactId: string; name: string }
  | { verdict: "ok" };

/**
 * Thrown by createOrMergeContact in reject mode when the caller did not override. Carries the matched
 * record.
 */
export class DuplicateContactError extends Error {
  constructor(readonly match: DuplicateMatch) {
    super(`duplicate of contact ${match.contactId} (${match.reason})`);
    this.name = "DuplicateContactError";
  }
}

/** The existing record it matched is at /contacts/{matchedId}. */
export interface SkippedDuplicate {
  row: number;
  name: string;
  company: string | null;
  matchedId: string;
  matchedName: string;
  reason: DuplicateReason;
}

/**
 * Null when it is not a duplicate error (the caller rethrows those). `rowIndex` is 0-based; the report
 * shows it 1-based.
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
 * Rejects on the strongest identifiers first (same email or mobile), then on same person and a
 * fuzzy-matching company. phone_hq / phone_direct are NEVER consulted: HQ is a shared switchboard.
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

  const first = input.firstName.trim().toLowerCase();
  const last = (input.lastName ?? "").trim().toLowerCase();
  if (!first || !input.companyName) return { verdict: "ok" };

  const threshold = opts.threshold ?? (await getCompanyMatchThreshold(db));
  const companyIds = await findMatchingCompanyIds(db, input.companyName, threshold);
  if (companyIds.length === 0) return { verdict: "ok" };

  const sameName = await findContactsByNameInCompanies(db, first, last, companyIds);
  if (sameName.length === 0) return { verdict: "ok" };

  // A same-name colleague is a DIFFERENT person only when both email and mobile are present on both sides
  // and differ. Otherwise presumed the same: reject.
  for (const cand of sameName) {
    const emailConflict =
      !!normalizedEmail && !!cand.normalizedEmail && normalizedEmail !== cand.normalizedEmail;
    const mobileConflict =
      !!normalizedPhone && !!cand.normalizedPhone && normalizedPhone !== cand.normalizedPhone;
    if (emailConflict && mobileConflict) continue;
    return {
      verdict: "reject",
      match: { contactId: cand.id, name: displayName(cand), reason: "person_company" },
    };
  }

  // Every same-name candidate had both identifiers conflicting: allow, flagged.
  return { verdict: "flag", contactId: sameName[0]!.id, name: displayName(sameName[0]!) };
}

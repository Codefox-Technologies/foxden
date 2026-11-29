import { orgIdForDomain } from "@codefox/shared/tenancy";
import { libraryClientSpacePath } from "@codefox/shared/contracts/library-fennec.ts";
import { allowedEmailDomains, env, features } from "@/config/env";

/**
 * Whether this Fennec can keep its client documents in Library (phase 2),
 * and what it tells Library it is.
 *
 * Two things must hold: the pair is configured (`LIBRARY_FENNEC_SECRET` and
 * `LIBRARY_ORIGIN`), and this instance has an organisation to name, which is
 * its first sign-in domain, as the Cape webhook derives it. Library refuses
 * an event for an organisation it does not have, so without one nothing
 * could ever be delivered.
 */

/** This instance's organisation as Library knows it (`org_<domain>`), or null with no sign-in domain. */
export function libraryOrgId(): string | null {
  const domain = allowedEmailDomains()[0];
  return domain ? orgIdForDomain(domain) : null;
}

/** Why the Library choice is not available here, in a sentence; null when it is. */
export function libraryPairIssue(): string | null {
  if (!features.libraryPair()) {
    return "Vulpes Library is not connected to this Fennec: set LIBRARY_FENNEC_SECRET and LIBRARY_ORIGIN on the box (the same secret as Vulpes'), then restart.";
  }
  if (!libraryOrgId()) {
    return "This Fennec has no sign-in domain (ALLOWED_EMAIL_DOMAINS), so it has no organisation to name to Vulpes. Set it on the box, then restart.";
  }
  return null;
}

/** Where a company's client space is in Library, or null while the pair is not configured. */
export function clientSpaceUrl(companyId: string): string | null {
  const origin = env().LIBRARY_ORIGIN;
  return origin && features.libraryPair() ? `${origin.replace(/\/+$/, "")}${libraryClientSpacePath(companyId)}` : null;
}

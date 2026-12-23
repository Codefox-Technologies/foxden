import { domainOf, isFreeMailDomain } from "@codefox/shared/tenancy";
import { admissionMode, codefoxConfigured } from "./deployment";

/** One set of rules for every door and every invitation. No store and no session, so `members.ts` can use it. */

export function envList(env: string | undefined): string[] {
  return (env || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function allowedDomains(): string[] {
  return envList(process.env.ALLOWED_EMAIL_DOMAINS);
}

/** The first allowed domain: the org of data from before sign-in. */
export function defaultDomain(): string {
  return allowedDomains()[0] || "codefox.ai";
}

// The last "@" counts, so `x@allowed.com@evil.com` belongs to evil.com.
export { domainOf };

export function isDomainAllowed(email: string): boolean {
  const allowed = allowedDomains();
  // No allowlist: any domain is in.
  if (!allowed.length) return true;
  // Never by domain, even when listed: every account at the provider would be a member of one org.
  if (isFreeMailDomain(domainOf(email))) return false;
  return allowed.includes(domainOf(email));
}

/**
 * One rule for every door and every invitation, so nobody is invited whom a door then refuses. With Codefox
 * Auth the console's grant decides; with `ARCTIC_ADMISSION=members` the invitation does; otherwise the
 * allowlist.
 */
export function addressAdmitted(email: string, env: Record<string, string | undefined> = process.env): boolean {
  return codefoxConfigured(env) || admissionMode(env) === "members" || isDomainAllowed(email);
}

/** Null when it can be used. Checked as it is written, so the refusal reaches the person sending it. */
export function invitationRefusal(email: string, env: Record<string, string | undefined> = process.env): string | null {
  if (addressAdmitted(email, env)) return null;
  const domain = domainOf(email);
  const admitted = allowedDomains().filter((d) => !isFreeMailDomain(d));
  const which = admitted.length ? ` This workspace admits addresses at ${admitted.join(", ")}.` : "";
  return isFreeMailDomain(domain)
    ? `${email} cannot be invited: a personal address at ${domain} cannot sign in to this workspace.${which}`
    : `${email} cannot be invited: addresses at ${domain} cannot sign in to this workspace.${which}`;
}

/** Its message is the refusal. */
export class InvitationRefused extends Error {
  readonly code = "invitation_refused";
}

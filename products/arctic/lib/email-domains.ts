import { isFreeMailDomain } from "@codefox/shared/tenancy";
import { admissionMode, codefoxConfigured } from "./deployment";

/**
 * Which addresses may be in this workspace, as one set of rules every door
 * and every invitation reads. No store and no session here, so `members.ts`
 * (which `tenancy.ts` imports) can apply the same rule at the moment an
 * invitation is written.
 */

/** Comma-separated AUTH config, as lowercased lists. */
export function envList(env: string | undefined): string[] {
  return (env || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function allowedDomains(): string[] {
  return envList(process.env.ALLOWED_EMAIL_DOMAINS);
}

/** The org all pre-auth / legacy data belongs to (first allowed domain). */
export function defaultDomain(): string {
  return allowedDomains()[0] || "codefox.ai";
}

export function domainOf(email: string): string {
  // The LAST "@": `x@allowed.com@evil.com` belongs to evil.com, not allowed.com.
  const at = email.lastIndexOf("@");
  return at < 0 ? "" : email.slice(at + 1).trim().toLowerCase();
}

export function isDomainAllowed(email: string): boolean {
  const allowed = allowedDomains();
  // If no allowlist is configured, accept any domain (single-tenant fallback).
  if (!allowed.length) return true;
  // A free-mail domain never admits by domain, even listed: `foxden init` once derived the list from an
  // owner@gmail.com address, and every Gmail account was then a member of one shared org.
  if (isFreeMailDomain(domainOf(email))) return false;
  return allowed.includes(domainOf(email));
}

/**
 * Whether this box lets `email` in once somebody has vouched for it: an
 * identity provider at sign-in, or a manager by inviting it. One rule for
 * every door (Google, Microsoft, OIDC, the password door) and for every
 * invitation, written, claimed or signed in with afterwards, so nothing can
 * invite a person a door will then refuse.
 *
 * - Codefox Auth (`CODEFOX_AUTH_ISSUER`): the console's grant decides, and
 *   the allowlist is not consulted (`lib/admission.ts`). While it is set the
 *   Google, Microsoft and OIDC doors are not registered at all.
 * - Invite-only admission (`ARCTIC_ADMISSION=members`): the invitation is the
 *   rule, so any domain a manager names is in.
 * - Otherwise the allowlist (`isDomainAllowed`).
 */
export function addressAdmitted(email: string, env: Record<string, string | undefined> = process.env): boolean {
  return codefoxConfigured(env) || admissionMode(env) === "members" || isDomainAllowed(email);
}

/**
 * Why an invitation to `email` would be refused when the person came to use
 * it, in a manager's words, or null when it can be used. `inviteMember`
 * checks every invitation with this as it is written (the People page, the
 * MCP tool, a re-send, Codefox Admin's invitation), so the refusal reaches the
 * person sending it rather than the person accepting it.
 */
export function invitationRefusal(email: string, env: Record<string, string | undefined> = process.env): string | null {
  if (addressAdmitted(email, env)) return null;
  const domain = domainOf(email);
  const admitted = allowedDomains().filter((d) => !isFreeMailDomain(d));
  const which = admitted.length ? ` This workspace admits addresses at ${admitted.join(", ")}.` : "";
  return isFreeMailDomain(domain)
    ? `${email} cannot be invited: a personal address at ${domain} cannot sign in to this workspace.${which}`
    : `${email} cannot be invited: addresses at ${domain} cannot sign in to this workspace.${which}`;
}

/** Thrown by `inviteMember` when `invitationRefusal` refuses; its message is the refusal. */
export class InvitationRefused extends Error {
  readonly code = "invitation_refused";
}

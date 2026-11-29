import { isFreeMailDomain } from "../tenancy/domains.ts";
import type { OidcIdentity } from "./oidc.ts";

export type SsoRefusal = "unverified_email" | "domain_not_allowed";
export type SsoDecision =
  | { ok: true; email: string; name: string | null }
  | { ok: false; reason: SsoRefusal };

/** Pure admission decision; finding the local account stays in each product. */
export function evaluateSsoIdentity(
  identity: Pick<OidcIdentity, "email" | "emailVerified" | "name" | "hostedDomain">,
  allowedDomains: string[],
): SsoDecision {
  if (!identity.emailVerified) return { ok: false, reason: "unverified_email" };

  const emailDomain = identity.email.split("@")[1]?.toLowerCase() ?? "";
  const hd = identity.hostedDomain?.toLowerCase() ?? null;
  // `hd` is Workspace-asserted, so authoritative; a bare address suffix is weaker.
  const domain = hd ?? emailDomain;
  if (!domain || !allowedDomains.includes(domain)) return { ok: false, reason: "domain_not_allowed" };
  // A free-mail domain never admits by domain, even listed: `foxden init` once derived the list from the owner's own
  // address, and an owner@gmail.com install then let in every Gmail account there is.
  if (isFreeMailDomain(domain)) return { ok: false, reason: "domain_not_allowed" };
  // `hd` disagreeing with the address: refuse rather than guess.
  if (hd && emailDomain && hd !== emailDomain) return { ok: false, reason: "domain_not_allowed" };

  return { ok: true, email: identity.email, name: identity.name };
}

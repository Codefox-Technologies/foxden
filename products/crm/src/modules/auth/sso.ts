import type { OidcIdentity } from "@codefox/shared/auth/oidc.ts";
import { evaluateSsoIdentity } from "@codefox/shared/auth/sso.ts";
import type { IdTokenClaims } from "@/modules/integrations/google/oauth";

/**
 * For the shared `evaluateSsoIdentity`, which makes the admission decision. `allowedEmailDomains()` is
 * empty when the variable is blank. On `domain_not_allowed` the callback still lets in an address the
 * instance already knows, where Google answers for it, and makes nobody new of it (`knownOnly`).
 */
export function oidcIdentity(claims: IdTokenClaims): OidcIdentity {
  return {
    provider: "google",
    subject: claims.sub ?? "",
    email: claims.email,
    emailVerified: claims.emailVerified,
    name: claims.name,
    picture: null,
    hostedDomain: claims.hd,
  };
}

/** The consumer domains whose addresses Google issues itself. */
const GOOGLE_MAIL_DOMAINS = ["gmail.com", "googlemail.com"];

/**
 * True only for a Workspace account (`hd`) or a Gmail one. A consumer Google account can be opened on any
 * address and proved that mailbox only when it was made, so its holder may no longer hold the mailbox.
 * Admitting by address alone is only safe where this is true.
 */
export function googleOwnsAddress(claims: IdTokenClaims | null): boolean {
  if (!claims) return false;
  if (claims.hd) return true;
  return GOOGLE_MAIL_DOMAINS.includes(claims.email.split("@")[1]?.toLowerCase() ?? "");
}

/**
 * `true` means no new account. A tenant on the allowlist is the instance's own (`false`). Any other tenant
 * goes by the domain rule: a listed domain admits, anything else may only reach an existing account or
 * invitation, so a stranger's own tenant makes nobody.
 */
export function entraKnownOnly(
  decision: { email: string; name: string | null; tenantListed: boolean },
  allowedDomains: string[],
): boolean {
  if (decision.tenantListed) return false;
  const byDomain = evaluateSsoIdentity(
    { email: decision.email, emailVerified: true, name: decision.name, hostedDomain: null },
    allowedDomains,
  );
  return !byDomain.ok;
}

import type { OidcIdentity } from "@codefox/shared/auth/oidc.ts";
import { evaluateSsoIdentity } from "@codefox/shared/auth/sso.ts";
import type { IdTokenClaims } from "@/modules/integrations/google/oauth";

/**
 * Fennec's decoded Google claims as the shared kit's identity, for
 * `evaluateSsoIdentity` (`@codefox/shared/auth/sso`), which makes the
 * admission decision: `email_verified` required, the domain matched on `hd`
 * when Google supplies one and on the address only as a fallback, and an `hd`
 * that disagrees with the address refused. Fennec passes it
 * `allowedEmailDomains()`, which is empty when the variable is blank (FNC-95).
 *
 * `domain_not_allowed` is the domain's answer only. Where Google answers for
 * the address (`googleOwnsAddress`), the callback still lets it in when the
 * instance already knows it — a member, an invitation, the first owner — and
 * makes nobody new of it (`findOrCreateSsoUser`'s `knownOnly`).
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
 * Whether Google answers for this address now, and not merely once: a
 * Workspace account (`hd` — its admin verified the domain) or a Gmail one. A
 * consumer Google account can be opened on any address, and Google proved that
 * mailbox only when the account was made, so for any other address the person
 * holding the Google account may no longer hold the mailbox — somebody who has
 * left the company that owns it, for one. Admitting by address alone is only
 * safe where this is true.
 */
export function googleOwnsAddress(claims: IdTokenClaims | null): boolean {
  if (!claims) return false;
  if (claims.hd) return true;
  return GOOGLE_MAIL_DOMAINS.includes(claims.email.split("@")[1]?.toLowerCase() ?? "");
}

/**
 * Whether a Microsoft sign-in may make a NEW account, as `knownOnly` for
 * `findOrCreateSsoUser`. A tenant on the allowlist is the instance's own, so
 * its people are admitted as before (`false`). Any other tenant (a blank list
 * accepts every work or school tenant, `evaluateEntraIdentity`) goes by the
 * domain rule Google's sign-in and Corsac's Microsoft one use: a listed
 * domain admits, anything else may only reach an account or invitation that
 * already exists (`true`), so a stranger's own tenant makes nobody.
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

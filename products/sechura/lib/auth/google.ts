import type { OidcIdentity } from "@codefox/shared/auth/oidc.ts";
import { SETUP_REQUIRED, type SetupRequired } from "@codefox/shared/auth/first-owner.ts";
import { withCommandTx } from "@/lib/db/tx";
import type { Id } from "@/lib/core/types";
import { resolveSignIn } from "./sign-in";
import { firstOwnerSignIn } from "./sso";

export const GOOGLE_ISSUER = "https://accounts.google.com";

/**
 * The shared callback has already checked state, nonce, verified email and the domain allowlist. Before
 * first boot only `SEED_OWNER_EMAIL` provisions the workspace; anybody else is `SETUP_REQUIRED`.
 */
export async function principalForGoogle(identity: OidcIdentity, allowedDomains: string[]): Promise<Id | null | SetupRequired> {
  // The email fallback needs a verified address AND an `hd` claim equal to its domain: a consumer
  // "conflicting account" created with a Workspace address carries no hd, so it can't claim or provision
  // that principal. `(issuer, subject)` matching is unaffected.
  const domain = identity.email.split("@")[1]?.toLowerCase() ?? "";
  const vouched = identity.emailVerified && !!identity.hostedDomain && identity.hostedDomain.toLowerCase() === domain;
  return withCommandTx(async (tx) => {
    // Only a vouched-for address may be the owner.
    if (vouched && (await firstOwnerSignIn(tx, { email: identity.email, name: identity.name })).kind === "not_owner") return SETUP_REQUIRED;
    return resolveSignIn(
      tx,
      { issuer: GOOGLE_ISSUER, subject: identity.subject, email: identity.email, name: identity.name },
      { emailVerified: vouched, domainAllowed: allowedDomains.map((d) => d.toLowerCase()).includes(domain), linkNeedsDomain: false },
    );
  });
}

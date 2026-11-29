import "server-only";
import { reportLink } from "./feed";

/**
 * Tell Codefox Auth which Fennec user a Google or Microsoft identity corresponds to.
 *
 * **Why this exists.** A grant necessarily precedes the account it grants
 * access to — an admin grants `fennec` to a person, and only later does that
 * person sign in and get a `usr_*` row here. Until then the grant's feed entry
 * can carry a placeholder that matches no Fennec user id, so the enforcement
 * layer cannot act on it. Reporting the link makes the console re-emit the
 * grant against the real id.
 *
 * **Best-effort, always.** Every failure is swallowed after a log line. This
 * runs on a sign-in path, and a console that is down or misconfigured must not
 * be able to stop somebody logging into the CRM — that is the whole reason the
 * two services are decoupled. A missed link self-heals: the next sign-in
 * reports it again.
 *
 * Takes a plain `{ provider, subject }` pair rather than the shared
 * `OidcIdentity` type: this repo's Google sign-in (PR #21) is a domain-
 * allowlist auto-provisioning flow with no persisted "linked SSO identity"
 * concept, so there is no `OidcIdentity` value sitting around to hand in. The
 * caller (the OAuth callback) builds the pair from the id token's `sub`
 * claim, which is the same value `OidcIdentity.subject` would have carried.
 * The Microsoft callback reports the Entra `oid` as provider `entra`, the
 * subject Admin keys a Microsoft identity by.
 *
 * The signing and the transport moved to
 * `@codefox/shared/contracts/feed-runtime.ts` (it was hand-rolled here, in
 * Corsac and in Arctic); this wrapper keeps Fennec's call shape.
 */
export async function reportIdentityLink(
  identity: { provider: "google" | "entra"; subject: string },
  externalUserId: string,
): Promise<void> {
  await reportLink(identity.subject, externalUserId, identity.provider);
}

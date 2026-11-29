import { reportLink } from "./feed";

/**
 * Tell Codefox Admin which Corsac user a Google or Microsoft identity corresponds to.
 *
 * **Why this exists.** A grant necessarily precedes the account it grants
 * access to — an admin grants `corsac` to a person, and only later does that
 * person sign in and get a `usr_*` row here. Until then the grant's feed entry
 * carries a placeholder that matches no Corsac user id, so the enforcement
 * layer cannot act on it. Reporting the link makes the console re-emit the
 * grant against the real id.
 *
 * **Best-effort, always.** Every failure is swallowed after a log line. This
 * runs on a sign-in path, and a console that is down or misconfigured must not
 * be able to stop somebody signing a document — that is the whole reason the
 * two services are decoupled. A missed link self-heals: the next sign-in
 * reports it again.
 *
 * The signing and the transport moved to
 * `@codefox/shared/contracts/feed-runtime.ts` (it was hand-rolled here, in
 * Fennec and in Arctic); this wrapper keeps Corsac's call shape.
 */
export async function reportIdentityLink(
  identity: { provider: "google" | "entra"; subject: string },
  externalUserId: string,
): Promise<void> {
  await reportLink(identity.subject, externalUserId, identity.provider);
}

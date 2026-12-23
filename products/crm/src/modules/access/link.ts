import "server-only";
import { reportLink } from "./feed";

/**
 * A grant can precede the account it is for, and then names no Fennec user. Reporting the link makes the
 * console re-emit it against the real id. Always best-effort: this runs on sign-in, and a console that is
 * down must never stop somebody signing in. The next sign-in reports a missed link again. Microsoft is
 * reported as provider `entra` with the Entra `oid`, the subject Admin keys it by.
 */
export async function reportIdentityLink(
  identity: { provider: "google" | "entra"; subject: string },
  externalUserId: string,
): Promise<void> {
  await reportLink(identity.subject, externalUserId, identity.provider);
}

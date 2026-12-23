import { reportLink } from "./feed";

/**
 * A grant comes before the account it is for, so until this is reported the feed's entry matches no Corsac
 * user and cannot be enforced.
 * Best effort: every failure is logged and swallowed, because a console that is down must never stop a
 * sign-in. A missed link heals at the next sign-in.
 */
export async function reportIdentityLink(
  identity: { provider: "google" | "entra"; subject: string },
  externalUserId: string,
): Promise<void> {
  await reportLink(identity.subject, externalUserId, identity.provider);
}

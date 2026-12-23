import { reportLink } from "./feed";

/**
 * Best-effort: this runs on a sign-in path, and Admin being down must not stop somebody opening their forms. The next
 * sign-in reports it again.
 */
export async function reportIdentityLink(
  identity: { provider: "google" | "entra"; subject: string },
  externalUserId: string,
): Promise<void> {
  await reportLink(identity.subject, externalUserId, identity.provider);
}

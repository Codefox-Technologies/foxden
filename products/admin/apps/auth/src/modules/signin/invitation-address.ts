import type { DbOrTx } from "@/db/client";
import { findValidInvitation, InvitationRefused } from "@/modules/invitations/service";

/**
 * Did a sign-in started from an invitation's page come back as somebody else?
 *
 * The invitation page's buttons carry its token through the sign-in (`OauthState.invite`, the email form's `invite`
 * field). When the token still names a usable invitation and the address that signed in is not the one it was
 * issued to, the sign-in is refused as `invitation_email_mismatch` on the invitation's own page, which names the
 * invited address and offers the ways in again. Checked before anything is resolved or created for the account, so
 * a wrong Google account is never provisioned on the way to being told so.
 *
 * A token that no longer reads (used, withdrawn, expired, unknown) is no invitation: the sign-in goes on by the
 * ordinary rules, which is what a person who already accepted it needs.
 */
export async function wrongAccountForInvitation(db: DbOrTx, token: string | null | undefined, email: string): Promise<boolean> {
  if (!token) return false;
  let invitation: { email: string };
  try {
    invitation = await findValidInvitation(db, token);
  } catch (error) {
    if (error instanceof InvitationRefused) return false;
    throw error;
  }
  return invitation.email.trim().toLowerCase() !== email.trim().toLowerCase();
}

/** Where a refused invitation sign-in goes: the invitation's page, which says whose it is. */
export function invitationMismatchPath(token: string): string {
  return `/invite/${encodeURIComponent(token)}?refused=invitation_email_mismatch`;
}

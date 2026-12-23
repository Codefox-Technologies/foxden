import type { DbOrTx } from "@/db/client";
import { findValidInvitation, InvitationRefused } from "@/modules/invitations/service";

/**
 * When the token still names a usable invitation and another address signed in, the sign-in is refused on the
 * invitation's page. Checked before anything is resolved or created, so a wrong account is never provisioned.
 * A token that no longer reads is no invitation: the ordinary rules go on.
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

export function invitationMismatchPath(token: string): string {
  return `/invite/${encodeURIComponent(token)}?refused=invitation_email_mismatch`;
}

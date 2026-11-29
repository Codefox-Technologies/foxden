"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod/v3";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { setPortalAccountDisabled } from "@/modules/partners/portal-accounts";
import { invitePartnerAndMail, type InviteRefusal } from "@/modules/portal/invite";

/**
 * Inviting a partner into the portal, from the CRM side (Bastian: admins only).
 *
 * The role check lives in `invitePartnerToPortal` as well as here. This one
 * gives the admin a sentence instead of an exception; that one is what actually
 * holds if a future caller forgets.
 */

export interface PortalInviteState {
  error?: InviteRefusal | "input" | "failed";
  /** The single-use link, shown once so an admin can pass it on by hand. */
  link?: string;
  /** False when email is off or the provider refused — say so, never imply sent. */
  emailed?: boolean;
  /** This server has no mail provider: nothing failed, there was nothing to send with. */
  mailOff?: boolean;
  email?: string;
  /** What was typed, handed back: React resets a form after its action, and
   *  the fields went back to the partner's own name and address while the
   *  link under them was somebody else's. */
  typed?: { name: string; email: string };
}

const inviteSchema = z.object({
  partnerId: z.string().min(1),
  email: z.string().email().max(320),
  name: z.string().min(1).max(200),
});

export async function invitePartnerToPortalAction(
  _prev: PortalInviteState,
  formData: FormData,
): Promise<PortalInviteState> {
  const user = await requireUser();
  const typed = { name: String(formData.get("name") ?? ""), email: String(formData.get("email") ?? "") };
  const parsed = inviteSchema.safeParse({
    partnerId: formData.get("partnerId"),
    email: formData.get("email"),
    name: formData.get("name"),
  });
  if (!parsed.success) return { error: "input", typed };

  const invited = await invitePartnerAndMail(db, parsed.data, { userId: user.id, role: user.role });
  if (!invited.ok) return { error: invited.error, typed };
  revalidatePath(`/partners/${parsed.data.partnerId}`);
  return { link: invited.link, emailed: invited.emailed, mailOff: invited.mailOff, email: invited.email, typed };
}

/** Revoke or restore one portal account. Admins only, enforced in the service. */
export async function setPortalAccessAction(
  partnerId: string,
  partnerUserId: string,
  disabled: boolean,
): Promise<void> {
  const user = await requireUser();
  if (!partnerId || !partnerUserId) return;
  await db.transaction((tx) =>
    setPortalAccountDisabled(tx, { partnerUserId, disabled }, { userId: user.id, role: user.role }),
  );
  revalidatePath(`/partners/${partnerId}`);
}

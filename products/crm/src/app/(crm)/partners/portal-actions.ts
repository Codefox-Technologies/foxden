"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod/v3";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { setPortalAccountDisabled } from "@/modules/partners/portal-accounts";
import { invitePartnerAndMail, type InviteRefusal } from "@/modules/portal/invite";

/**
 * Admins only. `invitePartnerToPortal` checks the role too, and that is the check that holds; this one
 * gives the admin a sentence instead of an exception.
 */

export interface PortalInviteState {
  error?: InviteRefusal | "input" | "failed";
  /** The single-use link, shown once. */
  link?: string;
  /** False when email is off or the provider refused: say so, never imply sent. */
  emailed?: boolean;
  /** This server has no mail provider: nothing failed. */
  mailOff?: boolean;
  email?: string;
  /** What was typed, handed back: React resets a form after its action. */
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

/** Admins only, enforced in the service. */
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

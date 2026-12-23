"use server";

import { revalidatePath } from "next/cache";
import { isRole, type Role } from "@codefox/shared/access/membership.ts";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { inviteMember, isRefused, setMemberLevel, withdrawInvitation } from "@/lib/access/manage";
import { invitePath } from "@/lib/auth/invite";
import { requireActionUser } from "@/lib/auth/require";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { HEAD } from "@/lib/brand/head";

/** Each asks for a person who can manage Growth, and each refuses while Foxden Admin manages people. */

export type InviteState = ActionState<{ link?: string; email?: string }>;

export async function inviteAction(_prev: InviteState, form: FormData): Promise<InviteState> {
  try {
    const user = await requireActionUser();
    const email = String(form.get("email") ?? "").trim();
    const level = String(form.get("role") ?? "member");
    const role: Role = isRole(level) ? level : "member";
    const made = await inviteMember(getDb(), user, { email, role });
    if (isRefused(made)) return made;
    revalidatePath("/settings/people");
    return { notice: `Invitation made for ${email}. Copy the link and send it to them yourself: ${HEAD.name} sends no email.`, link: `${env().BASE_URL}${invitePath(made.token)}`, email };
  } catch (err) {
    return actionError(err, "The invitation could not be made. Try again.");
  }
}

export async function revokeInviteAction(inviteId: string): Promise<{ error?: string }> {
  try {
    const done = await withdrawInvitation(getDb(), await requireActionUser(), inviteId);
    if (isRefused(done)) return done;
    revalidatePath("/settings/people");
    return {};
  } catch (err) {
    return actionError(err, "The invitation could not be withdrawn. Try again.");
  }
}

export async function setLevelAction(userId: string, level: string): Promise<{ error?: string }> {
  try {
    const done = await setMemberLevel(getDb(), await requireActionUser(), userId, level);
    if (isRefused(done)) return done;
    revalidatePath("/settings/people");
    return {};
  } catch (err) {
    return actionError(err, "The level could not be changed. Try again.");
  }
}

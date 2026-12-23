"use server";

import { revalidatePath } from "next/cache";
import { MEMBERSHIP_COPY } from "@codefox/shared/access/copy.ts";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requirePageActor } from "@/lib/auth/page";
import { isDomainError } from "@/lib/core/errors";
import { withCommandTx } from "@/lib/db/tx";
import { REAUTH_TEXT } from "@/lib/people/copy";
import { changeRole, invitePerson, setPersonActive } from "@/lib/people/service";

/**
 * lib/people answers not_found to anyone but an admin in the app, and asks for a recent sign-in before a
 * change.
 */
export type PeopleState = ActionState;

const PATH = "/settings/people";
const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

async function run(fn: Parameters<typeof withCommandTx>[0], notice: string): Promise<PeopleState> {
  try {
    await withCommandTx(fn);
    revalidatePath(PATH);
    return { notice };
  } catch (e) {
    if (isDomainError(e) && e.code === "reauth_required") return { error: REAUTH_TEXT };
    if (isDomainError(e) && e.details?.reason === "last_admin") return { error: MEMBERSHIP_COPY.lastAdmin };
    if (isDomainError(e)) return { error: e.message };
    return actionError(e, "That didn't work. Try again.");
  }
}

export async function inviteAction(_: PeopleState, form: FormData): Promise<PeopleState> {
  const actor = await requirePageActor(PATH);
  const kind = s(form, "kind") === "guest" ? "guest" : "member";
  return run((tx) => invitePerson(tx, actor, { email: s(form, "email"), name: s(form, "name"), kind, role: s(form, "role") === "admin" ? "admin" : "member" }),
    kind === "guest" ? "Guest added. They see only the boards they are named on." : "Added. They can sign in with that address now.");
}

export async function roleAction(_: PeopleState, form: FormData): Promise<PeopleState> {
  const actor = await requirePageActor(PATH);
  const role = s(form, "role") === "admin" ? "admin" : "member";
  return run((tx) => changeRole(tx, actor, { principalId: s(form, "id"), role }), role === "admin" ? "Now a manager." : "Now a member.");
}

export async function activeAction(_: PeopleState, form: FormData): Promise<PeopleState> {
  const actor = await requirePageActor(PATH);
  const active = s(form, "active") === "true";
  return run((tx) => setPersonActive(tx, actor, { principalId: s(form, "id"), active }), active ? "Reactivated." : "Deactivated and signed out.");
}

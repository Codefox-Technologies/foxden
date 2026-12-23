"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requirePageActor } from "@/lib/auth/page";
import { isDomainError } from "@/lib/core/errors";
import { withCommandTx } from "@/lib/db/tx";
import {
  addTeamMemberAsAdmin, archiveTeamAsAdmin, createTeamAsAdmin, removeTeamMemberAsAdmin, renameTeamAsAdmin, restoreTeamAsAdmin,
} from "@/lib/teams/service";

/**
 * lib/teams/service answers not_found to anyone but an admin in the app. An archive refused because
 * automations use the team comes back as `inUse`, so the page can ask again.
 */
export type TeamState = ActionState<{ inUse?: string[] }>;

const PATH = "/settings/teams";
const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

async function run(fn: Parameters<typeof withCommandTx>[0], notice: string, teamId?: string): Promise<TeamState> {
  try {
    await withCommandTx(fn);
    revalidatePath(PATH);
    if (teamId) revalidatePath(`${PATH}/${teamId}`);
    return { notice };
  } catch (e) {
    if (isDomainError(e) && e.details?.reason === "team_in_use" && Array.isArray(e.details.automations))
      return { error: e.message, inUse: (e.details.automations as Array<{ name: string }>).map((a) => a.name) };
    if (isDomainError(e)) return { error: e.code === "forbidden" ? "You don't have permission to do that." : e.message };
    return actionError(e, "That didn't work. Try again.");
  }
}

export async function createTeamAction(_: TeamState, form: FormData): Promise<TeamState> {
  const actor = await requirePageActor(PATH);
  let id: string | null = null;
  const res = await run(async (tx) => { id = await createTeamAsAdmin(tx, actor, { name: s(form, "name"), key: s(form, "key") || undefined }); }, "Team created.");
  if (res.error || !id) return res;
  redirect(`${PATH}/${id}`);
}

/** Null when saved, else the refusal's words. */
export async function renameTeamInPlace(teamId: string, name: string): Promise<string | null> {
  const actor = await requirePageActor(PATH);
  return (await run((tx) => renameTeamAsAdmin(tx, actor, { teamId, name: String(name).trim() }), "Renamed.", teamId)).error ?? null;
}

export async function archiveTeamAction(_: TeamState, form: FormData): Promise<TeamState> {
  const actor = await requirePageActor(PATH);
  const teamId = s(form, "id");
  return run((tx) => archiveTeamAsAdmin(tx, actor, { teamId, acknowledge: s(form, "acknowledge") === "yes" }),
    "Archived. Its members no longer count as in it; restore it to bring it back.", teamId);
}

export async function restoreTeamAction(_: TeamState, form: FormData): Promise<TeamState> {
  const actor = await requirePageActor(PATH);
  const teamId = s(form, "id");
  return run((tx) => restoreTeamAsAdmin(tx, actor, { teamId }), "Restored.", teamId);
}

export async function addMemberAction(_: TeamState, form: FormData): Promise<TeamState> {
  const actor = await requirePageActor(PATH);
  const teamId = s(form, "id");
  if (!s(form, "principal")) return { error: "Choose someone to add." };
  return run((tx) => addTeamMemberAsAdmin(tx, actor, { teamId, principalId: s(form, "principal") }), "Added.", teamId);
}

export async function removeMemberAction(_: TeamState, form: FormData): Promise<TeamState> {
  const actor = await requirePageActor(PATH);
  const teamId = s(form, "id");
  return run((tx) => removeTeamMemberAsAdmin(tx, actor, { teamId, principalId: s(form, "principal") }), "Removed.", teamId);
}

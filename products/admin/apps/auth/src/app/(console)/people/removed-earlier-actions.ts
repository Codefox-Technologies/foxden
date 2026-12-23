"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@codefox/shared/http/action";
import { db } from "@/db/client";
import { ownerGate } from "@/lib/action-guard";
import { switchOffEarlierRemovals } from "@/modules/earlier-removals/service";

export async function switchOffEarlierAction(_: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const one = form.get("identityId");
  const people = await switchOffEarlierRemovals(db, { identityIds: typeof one === "string" && one ? [one] : "all", actorIdentityId: gate.admin.identityId });
  revalidatePath("/people");
  if (people === 0) return { ok: true, notice: "Nothing to do: nobody is on this list any more." };
  return { ok: true, notice: `Done for ${people === 1 ? "1 person" : `${people} people`}. Each product switches them off within a few minutes. Nothing of theirs is deleted.` };
}

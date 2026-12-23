"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@codefox/shared/http/action";
import { HAND_OVER_PRODUCTS, type HandOverProduct } from "@codefox/shared/contracts/hand-over.ts";
import { db } from "@/db/client";
import { ownerGate } from "@/lib/action-guard";
import { resultWords } from "@/lib/hand-over-words";
import { handOverWork, receivers } from "@/modules/hand-over/service";

const LEAVE = "leave";

/** The answer carries counts only. */
export async function handOverAction(_: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const identityId = String(form.get("identityId") ?? "");
  const all = String(form.get("all") ?? "");
  const to: Partial<Record<HandOverProduct, string>> = {};
  for (const app of HAND_OVER_PRODUCTS) {
    // A product the page drew no select for (nothing to move, or not read) is not asked.
    const own = form.get(`to.${app}`);
    if (typeof own !== "string" || own === LEAVE) continue;
    const chosen = own || all;
    if (chosen) to[app] = chosen;
  }
  if (!identityId || !Object.keys(to).length) return { error: "Choose who takes it over." };
  const results = await handOverWork(db, { identityId, to, actorIdentityId: gate.admin.identityId });
  const names = new Map((await receivers(db, identityId)).map((r) => [r.identityId, r.name]));
  revalidatePath(`/people/${identityId}/hand-over`);
  return { ok: true, notice: results.map((result) => resultWords(result, names.get(to[result.app] ?? "") ?? "That person")).join(" ") };
}

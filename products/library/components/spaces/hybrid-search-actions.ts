"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { setSpaceHybrid } from "@/lib/search/hybrid-settings";

/** "Search may find this space's pages by meaning" (0052), its managers', on screen only. lib/search/hybrid-settings.ts checks who may, and audits it. */
export async function setSpaceHybridAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const on = form.get("on") === "on";
    const changed = await setSpaceHybrid(getDb(), viewerOf(user), String(form.get("spaceId") ?? ""), on);
    revalidatePath("/", "layout");
    return { ok: true, notice: !changed ? "Nothing changed." : on ? "Saved. Search may find this space's pages by meaning." : "Saved. This space's pages are found by their words alone." };
  } catch (err) {
    return actionError(err, "Could not change how search finds this space's pages.");
  }
}

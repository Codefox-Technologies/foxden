"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { setHybridOn } from "@/lib/search/hybrid-settings";

/** Settings, Search (hybrid search, 0052): on or off for the organisation, an admin's. lib/search/hybrid-settings.ts checks who may, and audits it. */
export async function setHybridOnAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const on = form.get("on") === "on";
    const changed = await setHybridOn(getDb(), viewerOf(user), on);
    revalidatePath("/", "layout");
    return { ok: true, notice: !changed ? "Nothing changed." : on ? "Saved. Search finds pages by meaning as well as by words." : "Saved. Search ranks pages by words alone." };
  } catch (err) {
    return actionError(err, "Could not change how search ranks pages.");
  }
}

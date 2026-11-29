"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { setAskReads } from "@/lib/suite/settings";

/** "Ask may read this space" (phase 4), its managers', on screen only. lib/suite/settings.ts checks who may, and audits it. */
export async function setAskReadsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const on = form.get("on") === "on";
    const changed = await setAskReads(getDb(), viewerOf(user), String(form.get("spaceId") ?? ""), on);
    revalidatePath("/", "layout");
    return { ok: true, notice: !changed ? "Nothing changed." : on ? "Saved. Ask reads this space." : "Saved. Ask does not read this space." };
  } catch (err) {
    return actionError(err, "Could not change whether Ask reads this space.");
  }
}

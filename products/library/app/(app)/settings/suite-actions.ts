"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { setSuiteLinks, suiteProducts } from "@/lib/suite/settings";

/** Settings, Links to other products (phase 4): one switch per product, an admin's, each change audited. */
export async function setSuiteLinksAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    let changed = 0;
    // The products the page drew a switch for: one it does not list is left as it is.
    for (const { app } of await suiteProducts(getDb(), viewerOf(user).organisationId)) if (await setSuiteLinks(getDb(), viewerOf(user), app, form.get(app) === "on")) changed++;
    revalidatePath("/", "layout");
    return { ok: true, notice: changed ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "Could not change which products pages link into.");
  }
}

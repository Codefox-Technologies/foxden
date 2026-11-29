"use server";

import { revalidatePath } from "next/cache";
import { SUITE_GRAPH_APPS } from "@codefox/shared/contracts/suite-graph.ts";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { setAskOn, setSuiteLinks } from "@/lib/suite/settings";

/** Settings, Ask (phase 4): on or off for the organisation, an admin's. lib/suite/settings.ts checks who may, and audits it. */
export async function setAskOnAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const on = form.get("on") === "on";
    const changed = await setAskOn(getDb(), viewerOf(user), on);
    revalidatePath("/", "layout");
    return { ok: true, notice: !changed ? "Nothing changed." : on ? "Saved. People can ask questions of the pages they can read." : "Saved. Ask is off for everyone here." };
  } catch (err) {
    return actionError(err, "Could not change whether people can ask.");
  }
}

/** Settings, Links to other products (phase 4): one switch per product, an admin's, each change audited. */
export async function setSuiteLinksAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    let changed = 0;
    for (const app of SUITE_GRAPH_APPS) if (await setSuiteLinks(getDb(), viewerOf(user), app, form.get(app) === "on")) changed++;
    revalidatePath("/", "layout");
    return { ok: true, notice: changed ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "Could not change which products pages link into.");
  }
}

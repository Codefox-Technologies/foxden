"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { addGoal, archiveGoal, updateGoal, type GoalInput } from "@/lib/analytics/goals";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";

const read = (form: FormData): GoalInput => {
  const field = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : undefined;
  };
  return {
    name: field("name"),
    kind: field("kind"),
    event_name: field("event_name"),
    prop_key: field("prop_key") ?? "",
    prop_value: field("prop_value") ?? "",
    path: field("path"),
    form_id: field("form_id") ?? "",
    value_kind: field("value_kind"),
    value: field("value"),
    currency: field("currency"),
    site_id: field("site_id") ?? "",
  };
};

export async function addGoalAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await addGoal(getDb(), await requireActionUser(), read(form));
    if (isRefused(done)) return done;
    revalidatePath("/results/website");
    return { notice: "Goal added." };
  } catch (err) {
    return actionError(err, "The goal could not be added. Try again.");
  }
}

export async function updateGoalAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await updateGoal(getDb(), await requireActionUser(), id, read(form));
    if (isRefused(done)) return done;
    revalidatePath("/results/website");
    return { notice: "Goal saved." };
  } catch (err) {
    return actionError(err, "The goal could not be saved. Try again.");
  }
}

export async function archiveGoalAction(id: string): Promise<ActionState> {
  try {
    const done = await archiveGoal(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    revalidatePath("/results/website");
    return { notice: "Goal archived." };
  } catch (err) {
    return actionError(err, "The goal could not be archived. Try again.");
  }
}

"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { setAgentHold } from "@/lib/outward/hold";
import { setTrackingRules } from "@/lib/revenue/rules";
import { setTracking } from "@/lib/tracking/setting";

export async function setAgentHoldAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const on = form.getAll("on").map(String).at(-1) ?? "off";
    const done = await setAgentHold(getDb(), await requireActionUser(), on, "screen");
    if (isRefused(done)) return done;
    revalidatePath("/settings/privacy");
    return { notice: done.changed ? (done.on ? "Saved: what a tool asks to send or publish waits for a person." : "Saved: what a tool asks for goes without a person looking first.") : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The setting could not be changed. Try again.");
  }
}

/** Each through its own rule, with its own entry. */
export async function saveKeepingAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const months = (name: string) => (String(form.get(name) ?? "") === "" ? null : Number(form.get(name)));
  try {
    const db = getDb();
    const by = await requireActionUser();
    const visits = await setTrackingRules(db, by, { visits_keep_months: months("visits") }, "screen");
    if (isRefused(visits)) return visits;
    const opens = await setTracking(db, by, { keepMonths: months("opens") });
    if (isRefused(opens)) return opens;
    revalidatePath("/settings/privacy");
    return { notice: visits.applied.length || opens.changed ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "How long it is kept could not be saved. Try again.");
  }
}

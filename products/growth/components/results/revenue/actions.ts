"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";

/** For a person's own request; never held. */
export async function stopContactVisitsAction(contactId: string): Promise<{ error?: string }> {
  try {
    const { stopContactVisits } = await import("@/lib/revenue/people");
    const done = await stopContactVisits(getDb(), await requireActionUser(), contactId, "manager");
    if (isRefused(done)) return done;
    revalidatePath(`/contacts/${contactId}`);
    return {};
  } catch (err) {
    return actionError(err, "That could not be recorded. Try again.");
  }
}

/** For a manager. */
export async function setResultsRulesAction(input: Record<string, unknown>): Promise<ActionState> {
  try {
    const { setResultsRules } = await import("@/lib/revenue/revenue");
    const done = await setResultsRules(getDb(), await requireActionUser(), input as never);
    if (isRefused(done)) return done;
    revalidatePath("/settings/tracking");
    revalidatePath("/results");
    return { notice: "Saved" };
  } catch (err) {
    return actionError(err, "That could not be saved. Try again.");
  }
}

/** For a manager. */
export async function addCostAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const { addCost } = await import("@/lib/revenue/costs");
    const month = String(form.get("month") ?? "");
    const [y, m] = month.split("-").map(Number);
    const last = y && m ? new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) : "";
    const major = Number(String(form.get("amount") ?? "").replace(/,/g, ""));
    const done = await addCost(getDb(), await requireActionUser(), {
      from_day: month ? `${month}-01` : "",
      to_day: last,
      amount_minor: Number.isFinite(major) ? Math.round(major * 100) : NaN,
      currency: form.get("currency"),
      channel_id: form.get("channel_id"),
      campaign: form.get("campaign") ?? undefined,
      note: form.get("note") ?? undefined,
    });
    if (isRefused(done)) return done;
    revalidatePath("/results");
    return { notice: "Cost added." };
  } catch (err) {
    return actionError(err, "The cost could not be added. Try again.");
  }
}

/** On its channel and days (`update_cost`'s count_with_ads). */
export async function countCostWithAdsAction(id: string, on: boolean): Promise<ActionState> {
  try {
    const { updateCost } = await import("@/lib/revenue/costs");
    const done = await updateCost(getDb(), await requireActionUser(), id, { count_with_ads: on });
    if (isRefused(done)) return done;
    revalidatePath("/results");
    return { notice: on ? "Counted as well as ad spend." : "No longer counted on top of ad spend." };
  } catch (err) {
    return actionError(err, "The cost could not be changed. Try again.");
  }
}

/** For a manager; one from ads is refused. */
export async function removeCostAction(id: string): Promise<{ error?: string }> {
  try {
    const { removeCost } = await import("@/lib/revenue/costs");
    const done = await removeCost(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    revalidatePath("/results");
    return {};
  } catch (err) {
    return actionError(err, "The cost could not be removed. Try again.");
  }
}

"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { addPlanItem, removePlanItem } from "@/lib/plans/items";
import { archivePlan, createPlan, updatePlan, type PlanInput } from "@/lib/plans/plans";
import { PLANS_COPY } from "@/lib/plans/words";
import { mayReadRevenue } from "@/lib/revenue/revenue";

/** Each is the plan's own row only (lib/plans): nothing here sends, releases or holds a thing. */

const field = (form: FormData, name: string): string | undefined => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : undefined;
};
/**
 * Whole units typed ("5,000" or "5000.50") as hundredths; text that is not a number is passed on to be
 * refused.
 */
const minorOf = (raw: string): number | string => {
  const n = Number(raw.replace(/,/g, ""));
  return raw && Number.isFinite(n) ? Math.round(n * 100) : raw;
};

/** Only the fields the form drew, so one left out keeps its value. Money only for a viewer who sees it. */
function planInput(form: FormData, money: boolean): PlanInput {
  const input: PlanInput = {};
  for (const [key, name] of [["name", "name"], ["brief", "brief"], ["startsOn", "startsOn"], ["endsOn", "endsOn"], ["ownerId", "ownerId"]] as const) {
    const v = field(form, name);
    if (v !== undefined) input[key] = v;
  }
  const goalKind = field(form, "goalKind");
  if (goalKind !== undefined) {
    input.goalKind = goalKind;
    const target = field(form, "goalTarget") ?? "";
    input.goalTarget = goalKind === "none" ? null : goalKind === "revenue" ? minorOf(target) : target;
  }
  if (money) {
    const budget = field(form, "budget");
    if (budget !== undefined) input.budgetMinor = budget ? minorOf(budget) : null;
    const currency = field(form, "currency");
    if (currency !== undefined) input.currency = currency;
  }
  return input;
}

export async function createPlanAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  try {
    const by = await requireActionUser();
    const done = await createPlan(getDb(), by, planInput(form, await mayReadRevenue(getDb(), by)));
    if (isRefused(done)) return done;
    id = done.id;
  } catch (err) {
    return actionError(err, "The campaign could not be made. Try again.");
  }
  revalidatePath("/plans");
  redirect(`/plans/${id}`);
}

/**
 * From the version the page was drawn with: refused when the plan moved since, and the dialog keeps what was
 * typed.
 */
export async function updatePlanAction(id: string, version: number, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const by = await requireActionUser();
    const done = await updatePlan(getDb(), by, id, planInput(form, await mayReadRevenue(getDb(), by)), version);
    if (isRefused(done)) return done;
  } catch (err) {
    return actionError(err, "The campaign could not be saved. Try again.");
  }
  revalidatePath("/plans");
  revalidatePath(`/plans/${id}`);
  return { notice: PLANS_COPY.record.saved };
}

export async function archivePlanAction(id: string, version: number): Promise<ActionState> {
  try {
    const done = await archivePlan(getDb(), await requireActionUser(), id, version);
    if (isRefused(done)) return done;
  } catch (err) {
    return actionError(err, "The campaign could not be archived. Try again.");
  }
  revalidatePath("/plans");
  redirect(`/plans/${id}`);
}

/** The picker sends `kind:id`. */
export async function addToPlanAction(planId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const [kind, ...rest] = (field(form, "thing") ?? "").split(":");
  try {
    const done = await addPlanItem(getDb(), await requireActionUser(), planId, kind, rest.join(":"));
    if (isRefused(done)) return done;
    revalidatePath(`/plans/${planId}`);
    return { notice: done.added ? PLANS_COPY.record.added : PLANS_COPY.record.already };
  } catch (err) {
    return actionError(err, "That could not be added. Try again.");
  }
}

export async function removeFromPlanAction(planId: string, kind: string, objectId: string): Promise<ActionState> {
  try {
    const done = await removePlanItem(getDb(), await requireActionUser(), planId, kind, objectId);
    if (isRefused(done)) return done;
    revalidatePath(`/plans/${planId}`);
    return {};
  } catch (err) {
    return actionError(err, "That could not be removed. Try again.");
  }
}

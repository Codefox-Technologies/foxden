"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { parseBusinessInstant } from "@/common/business-days";
import { requireAdmin, requireUser } from "@/lib/session";
import { markOpportunityMilestone, voidRow } from "@/modules/milestones/service";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { changeOptionListItem, milestoneStepList, type OptionChange } from "@/modules/settings/option-lists";

/**
 * A line is a step in a cycle, often proved by several rows; this voids every one that counts, in one
 * transaction, so the step stops counting. Admins only.
 */
export async function voidMilestoneAction(
  milestoneIds: string[],
  path: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  const reason = String(form.get("reason") ?? "");
  try {
    await db.transaction(async (tx) => {
      for (const id of milestoneIds) await voidRow(tx, { id, reason }, admin.id);
    });
  } catch (err) {
    return actionError(err, "Could not void the milestone.");
  }
  revalidatePath(path);
  return {};
}

/** Dated on the business day the person picks. Anyone who can edit the opportunity. */
export async function markOpportunityMilestoneAction(
  dealId: string,
  step: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const happenedAt = parseBusinessInstant(String(form.get("date") ?? ""), "start");
  if (!happenedAt) return { error: "Give the date it happened." };
  try {
    await db.transaction((tx) => markOpportunityMilestone(tx, { dealId, step, happenedAt }, user.id));
  } catch (err) {
    return actionError(err, "Could not mark the milestone.");
  }
  revalidatePath(`/deals/${dealId}`);
  return {};
}

/** Each edit is one call into `changeOptionListItem`, which `set_milestone_step` calls too. Admins only. */
async function changeStep(pipelineId: string, input: Omit<OptionChange, "list">): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) => changeOptionListItem(tx, admin.id, { ...input, list: milestoneStepList(pipelineId) }));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath("/", "layout");
  return {};
}

export async function addMilestoneStepAction(pipelineId: string, option: { label: string; value: string; after?: string }): Promise<ActionState> {
  return changeStep(pipelineId, { key: option.value, label: option.label, add: true, ...(option.after ? { after: option.after } : {}) });
}

export async function setMilestoneStepAction(
  pipelineId: string,
  key: string,
  change: { label?: string; after?: string | null; archived?: boolean; role?: string | null },
): Promise<ActionState> {
  return changeStep(pipelineId, { key, ...change });
}

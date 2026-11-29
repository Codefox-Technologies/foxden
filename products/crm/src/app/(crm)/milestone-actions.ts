"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { parseBusinessInstant } from "@/common/business-days";
import { requireAdmin, requireUser } from "@/lib/session";
import { markOpportunityMilestone, voidRow } from "@/modules/milestones/service";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { changeOptionListItem, milestoneStepList, type OptionChange } from "@/modules/settings/option-lists";

/**
 * The admin's "Void" on a line of the company page's Sales cycle box (Bastian's
 * PRD of 5 October, section 5 rule 6: an admin can void any row, with a
 * reason). A line is a step in a cycle, often proved by several rows; it voids
 * every one that counts, in one transaction with the one reason, so the step
 * stops counting as the button says. Admins only; the MCP tool
 * `void_milestone` is its twin, one row at a time. Bound with the line's rows
 * and the page to refresh, so the form posts only the reason.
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

/**
 * One of the buttons in an opportunity's Milestones box (section 6, "Marking
 * route steps by hand"): the step, dated on the business day the person picks.
 * Anyone who can edit the opportunity; the MCP tool
 * `mark_opportunity_milestone` is its twin. Bound with the deal and the step,
 * so the form posts only the date.
 */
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

/**
 * "Edit list…" on an opportunity's Milestones box (PROC-08): a
 * pipeline's own steps, added, renamed, moved, archived and given the role
 * that fills them in, each one call into `changeOptionListItem`, the service
 * `set_milestone_step` calls too. Admins only. Bound with the pipeline.
 */
async function changeStep(pipelineId: string, input: Omit<OptionChange, "list">): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) => changeOptionListItem(tx, admin.id, { ...input, list: milestoneStepList(pipelineId) }));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  // Every opportunity of the pipeline, the funnel and the reports read the list.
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

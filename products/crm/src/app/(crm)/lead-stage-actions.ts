"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { changeOptionListItem, setStageConverts, setStageOnBoard, startPipelineAt } from "@/modules/settings/option-lists";

/** The service `set_lead_stage` calls too, so both get the same refusals. Admins only. */
export async function setLeadStageAction(
  key: string,
  change: { label?: string; after?: string | null; archived?: boolean; moveTo?: string },
): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) =>
      changeOptionListItem(tx, admin.id, {
        list: "lead_stage",
        key,
        ...(change.label !== undefined ? { label: change.label } : {}),
        ...(change.after !== undefined ? { after: change.after } : {}),
        ...(change.archived !== undefined ? { archived: change.archived } : {}),
        // Archiving a stage that holds leads moves them here first.
        ...(change.moveTo ? { moveTo: change.moveTo } : {}),
      }),
    );
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath("/", "layout");
  return {};
}

/** Where outreach ends. Admins only. */
export async function startPipelineAction(key: string): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) => startPipelineAt(tx, admin.id, key));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath("/", "layout");
  return {};
}

/** Whether a lead at this stage converts. Admins only. */
export async function setStageConvertsAction(key: string, converts: boolean): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) => setStageConverts(tx, admin.id, key, converts));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath("/", "layout");
  return {};
}

/** The Opportunities board's lead columns. Admins only. */
export async function setStageOnBoardAction(key: string, onBoard: boolean): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) => setStageOnBoard(tx, admin.id, key, onBoard));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath("/", "layout");
  return {};
}

/** A stage of the admin's own, with no role. Admins only. */
export async function addLeadStageAction(option: { label: string; value: string; after?: string }): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) =>
      changeOptionListItem(tx, admin.id, { list: "lead_stage", key: option.value, label: option.label, add: true, ...(option.after ? { after: option.after } : {}) }),
    );
  } catch (err) {
    return actionError(err, "Could not add that stage.");
  }
  revalidatePath("/", "layout");
  return {};
}

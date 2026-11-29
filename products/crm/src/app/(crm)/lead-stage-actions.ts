"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { changeOptionListItem, setStageConverts, setStageOnBoard, startPipelineAt } from "@/modules/settings/option-lists";

/**
 * A lead stage's ⋯ on the Leads board and "Edit list…" beside the stage strip
 * (the configuration plan): rename, move and archive one stage, by
 * the service `set_lead_stage` calls, so the screen and an agent get the same
 * refusals. Admins only.
 */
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
        // Archiving a stage that holds leads moves them here first (Corwin).
        ...(change.moveTo ? { moveTo: change.moveTo } : {}),
      }),
    );
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  // Every page that names a lead stage: the strip, the lead's stage bar, the reports.
  revalidatePath("/", "layout");
  return {};
}

/** "Pipeline starts here" on a lead stage's ⋯ (PROC-04): where outreach ends. Admins only. */
export async function startPipelineAction(key: string): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) => startPipelineAt(tx, admin.id, key));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  // The Overview, Reports and every number split into outreach and pipeline.
  revalidatePath("/", "layout");
  return {};
}

/** "Can convert from here" on a lead stage's ⋯ (PROC-02): whether a lead at it converts. Admins only. */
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

/** "Worked on the Opportunities board" on a lead stage's ⋯ (PROC-14): the board's lead columns. Admins only. */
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

/** "Add" in the lead stage list's "Edit list…" (Decision 3): a stage of the admin's own, with no role. Admins only. */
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

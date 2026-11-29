"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { applySetup, exportSetup, type SetupResult } from "@/modules/setup/service";

/**
 * Settings, Workspace's "Download this setup" and "Apply a setup" (the
 * configuration plan's Day 5, PLAT-09): instance administration, so Settings is
 * its home. Each is one call into `modules/setup`, the service
 * `export_configuration` and `apply_configuration` call too. Admins only.
 */
export async function exportSetupAction(): Promise<ActionState<{ file?: string }>> {
  await requireAdmin();
  try {
    return { file: JSON.stringify(await exportSetup(db), null, 2) };
  } catch (err) {
    return actionError(err, "Could not read this setup.");
  }
}

/** The preview: what the file would change, and nothing written. */
export async function previewSetupAction(file: string): Promise<ActionState<{ result?: SetupResult }>> {
  const admin = await requireAdmin();
  try {
    return { result: await db.transaction((tx) => applySetup(tx, admin.id, file, { dryRun: true })) };
  } catch (err) {
    return actionError(err, "Could not read that file.");
  }
}

/** The apply, in one transaction, after the person saw the preview. */
export async function applySetupAction(file: string): Promise<ActionState<{ result?: SetupResult }>> {
  const admin = await requireAdmin();
  let result: SetupResult;
  try {
    result = await db.transaction((tx) => applySetup(tx, admin.id, file, { dryRun: false }));
  } catch (err) {
    return actionError(err, "Could not apply that setup. Nothing was changed.");
  }
  // Lists, stages, words and settings show on every page.
  revalidatePath("/", "layout");
  return { result };
}

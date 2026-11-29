"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { applySetup, type SetupResult } from "@/lib/setup/apply";

/** The most a setup file may be, on screen: what MCP and the command line take too, with room for a logo. */
const MAX_FILE = 8 * 1024 * 1024;

/**
 * Settings, Organisation's "Apply a setup" (lib/setup/): the preview (a dry run, nothing changed) and the apply, each
 * one call into the same service, as the admin who is signed in: a person, so what lets AI do more applies too.
 */
async function run(file: string, dryRun: boolean): Promise<ActionState<{ result?: SetupResult }>> {
  try {
    const user = await requireActionUser();
    if (file.length > MAX_FILE) return { error: "That file is too large to be a setup." };
    const result = await applySetup(getDb(), viewerOf(user), file, { dryRun, by: "screen" });
    if (!dryRun) revalidatePath("/", "layout");
    return { ok: true, result };
  } catch (err) {
    return actionError(err, dryRun ? "Could not read that setup." : "Could not apply that setup. Nothing was changed.");
  }
}

export async function previewSetupAction(file: string): Promise<ActionState<{ result?: SetupResult }>> {
  return run(file, true);
}

export async function applySetupAction(file: string): Promise<ActionState<{ result?: SetupResult }>> {
  return run(file, false);
}

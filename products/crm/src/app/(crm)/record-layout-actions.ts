"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import type { RecordLayout, RecordObject } from "@/modules/settings/record-cards";
import { setRecordLayout } from "@/modules/settings/record-layout";

/**
 * A record page's Edit layout (Corwin): Done saves the page as laid out,
 * for the person or, by an admin, for the team; "Back to the team's layout"
 * drops their own. The same service as `set_record_layout`, so its refusals
 * and audit rows are the same.
 */
export async function saveRecordPageLayoutAction(
  object: RecordObject,
  layout: Omit<RecordLayout, "object"> | null,
  scope: "me" | "team",
): Promise<ActionState> {
  const user = await requireUser();
  try {
    await db.transaction((tx) => setRecordLayout(tx, user, layout ? { object, scope, ...layout } : { object, scope, reset: true }));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath("/", "layout");
  return { ok: true };
}

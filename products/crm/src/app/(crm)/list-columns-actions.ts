"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import type { ColumnChoice } from "@/modules/settings/column-choice";
import { setListColumns } from "@/modules/settings/list-columns";

/**
 * A list's Options menu and column headers: the signed-in person's own
 * columns on that list, or null to go back to the list's own. The same
 * service as `set_list_columns` (Corwin), so its refusals and audit
 * rows are the same.
 */
export async function saveListColumnsAction(list: string, choice: ColumnChoice | null): Promise<ActionState> {
  const user = await requireUser();
  try {
    await db.transaction((tx) => setListColumns(tx, user, choice ? { list, ...choice } : { list, reset: true }));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath("/", "layout");
  return { ok: true };
}

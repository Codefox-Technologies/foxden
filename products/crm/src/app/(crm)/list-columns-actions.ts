"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import type { ColumnChoice } from "@/modules/settings/column-choice";
import { setListColumns } from "@/modules/settings/list-columns";

/** The signed-in person's own columns on that list; null goes back to the list's own. */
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

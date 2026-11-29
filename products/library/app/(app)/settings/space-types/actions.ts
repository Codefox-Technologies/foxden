"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { reorderSpaceTypes } from "@/lib/settings/space-type-order";

/** Settings, Space types: the list in a new order, a manager's. lib/settings/space-type-order.ts checks who may. */
export async function reorderSpaceTypesAction(keys: string[]): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const moved = await reorderSpaceTypes(getDb(), viewerOf(user), keys);
    revalidatePath("/", "layout");
    return { ok: true, notice: moved ? "Saved. The sidebar follows the new order." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "Could not save the order.");
  }
}

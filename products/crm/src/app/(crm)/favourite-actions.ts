"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { setFavourite, type SetFavouriteInput } from "@/modules/favourites/service";

/** Revalidates the layout, because a favourite is a row in the sidebar. */
export async function setFavouriteAction(input: SetFavouriteInput): Promise<ActionState> {
  const user = await requireUser();
  try {
    await db.transaction((tx) => setFavourite(tx, user, input));
  } catch (err) {
    return actionError(err, "Your favourites could not be saved.");
  }
  revalidatePath("/", "layout");
  return { ok: true };
}

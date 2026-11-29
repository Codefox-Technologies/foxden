"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { createPage } from "@/lib/pages/write";

/** The title a page made in one step starts with; the page view opens it with this title selected. */
const UNTITLED = "Untitled";

/**
 * A new doc page in one step, from a key or the palette: no dialog, just the page, made where the person
 * is (a space's top level, or beside the page they are on) and handed back so the caller can open it with
 * its title ready to type over. `createPage` checks the edit right as it does for the dialog.
 */
export async function createUntitledPageAction(spaceId: string, parentId: string | null): Promise<ActionState & { id?: string }> {
  try {
    const user = await requireActionUser();
    const { id } = await createPage(getDb(), viewerOf(user), { spaceId, parentId, title: UNTITLED, folder: false, artifact: false });
    revalidatePath("/", "layout");
    return { ok: true, id };
  } catch (err) {
    return actionError(err, "Could not make the page.");
  }
}

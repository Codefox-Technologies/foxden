"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { createPage } from "@/lib/pages/write";

/** The title a page made in one step starts with; the page view opens it with this title selected. */
const UNTITLED = "Untitled";

/** `createPage` checks the edit right. */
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

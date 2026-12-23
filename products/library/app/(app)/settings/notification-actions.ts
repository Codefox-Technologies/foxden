"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { setPageWatch, setSpaceWatch, type PageWatchChoice } from "@/lib/watches/watch";

/**
 * Watch on a page or a space (design §9), from the bell in its head. Each re-checks who is asking. What reaches a person,
 * and how, is the inbox's (`/api/notifications`).
 */

export async function setPageWatchAction(pageId: string, mode: PageWatchChoice): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const { title } = await setPageWatch(getDb(), viewerOf(user), pageId, mode);
    revalidatePath(`/p/${pageId}`);
    return { notice: mode === "stopped" ? `You stopped watching ${title}.` : mode === "branch" ? `You are watching ${title} and everything inside it.` : `You are watching ${title}.` };
  } catch (err) {
    return actionError(err, "Could not change what you watch.");
  }
}

export async function setSpaceWatchAction(spaceId: string, on: boolean): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const { name } = await setSpaceWatch(getDb(), viewerOf(user), spaceId, on);
    revalidatePath("/s/[slug]", "page");
    return { notice: on ? `You are watching every page in ${name}.` : `You stopped watching ${name}.` };
  } catch (err) {
    return actionError(err, "Could not change what you watch.");
  }
}

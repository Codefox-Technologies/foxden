"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { setSpaceCollaboration } from "@/lib/spaces/write";

/** A space's collaboration settings, its managers'. lib/spaces/write.ts checks who may and what each value may be. */
export async function setCollaborationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const value = (key: string) => String(form.get(key) ?? "") as never;
    await setSpaceCollaboration(getDb(), viewerOf(user), String(form.get("spaceId") ?? ""), {
      commentsFrom: value("commentsFrom"),
      suggestionsFrom: value("suggestionsFrom"),
      reviewAsks: value("reviewAsks"),
    });
    revalidatePath("/", "layout");
    return { ok: true, notice: "Saved." };
  } catch (err) {
    return actionError(err, "Could not change the setting.");
  }
}

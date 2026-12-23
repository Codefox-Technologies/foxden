"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { createPostTranslation } from "@/lib/blog/translations";
import { getDb } from "@/lib/db/client";
import { draftTranslation } from "@/lib/studio/translate";

/** Neither way publishes anything. */
export async function translatePostAction(postId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const language = String(form.get("language") ?? "");
  let to: string;
  try {
    const by = await requireActionUser();
    if (form.get("how") === "studio") {
      const done = await draftTranslation(getDb(), by, { kind: "blog_post", id: postId, language }, { via: "screen" });
      if ("error" in done) return { error: done.error };
      to = `/studio/drafts/${done.id}`;
    } else {
      const done = await createPostTranslation(getDb(), by, { postId, language, from: "copy" });
      if ("error" in done) return done;
      to = `/blog/${done.id}/edit`;
    }
  } catch (err) {
    return actionError(err, "The translation could not be made. Try again.");
  }
  revalidatePath(`/blog/${postId}`);
  redirect(to);
}

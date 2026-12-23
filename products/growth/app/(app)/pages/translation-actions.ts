"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { createPageTranslation } from "@/lib/pages/translations";
import { draftTranslation } from "@/lib/studio/translate";

/** Neither way publishes anything. */
export async function translatePageAction(pageId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const language = String(form.get("language") ?? "");
  let to: string;
  try {
    const by = await requireActionUser();
    if (form.get("how") === "studio") {
      const done = await draftTranslation(getDb(), by, { kind: "page", id: pageId, language }, { via: "screen" });
      if ("error" in done) return { error: done.error };
      to = `/studio/drafts/${done.id}`;
    } else {
      const done = await createPageTranslation(getDb(), by, { pageId, language, from: "copy" });
      if ("error" in done) return done;
      to = `/pages/${done.id}/edit`;
    }
  } catch (err) {
    return actionError(err, "The translation could not be made. Try again.");
  }
  revalidatePath(`/pages/${pageId}`);
  redirect(to);
}

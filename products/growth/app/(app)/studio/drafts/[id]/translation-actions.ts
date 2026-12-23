"use server";

import { and, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { studioDrafts } from "@/lib/db/schema";
import { createPageTranslation } from "@/lib/pages/translations";
import { createPostTranslation } from "@/lib/blog/translations";
import { setCampaignTranslation } from "@/lib/campaigns/translations";
import { TRANSLATE_REFUSE } from "@/lib/studio/translate";

/** The draft is used in the same transaction, through that content's own function. Nothing publishes or sends. */
export async function useTranslationAction(draftId: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  let to: string;
  try {
    const by = await requireActionUser();
    const db = getDb();
    const [draft] = await db.select({ language: studioDrafts.language, from: studioDrafts.translatedFrom }).from(studioDrafts).where(and(eq(studioDrafts.id, draftId), eq(studioDrafts.madeFor, by.id))).limit(1);
    if (!draft?.from || !draft.language) return { error: TRANSLATE_REFUSE.noDraft };
    if (draft.from.kind === "page") {
      const done = await createPageTranslation(db, by, { pageId: draft.from.id, language: draft.language, from: draftId });
      if ("error" in done) return done;
      to = `/pages/${done.id}/edit`;
    } else if (draft.from.kind === "blog_post") {
      const done = await createPostTranslation(db, by, { postId: draft.from.id, language: draft.language, from: draftId });
      if ("error" in done) return done;
      to = `/blog/${done.id}/edit`;
    } else {
      const done = await setCampaignTranslation(db, by, { campaignId: draft.from.id, language: draft.language, from: draftId }, "screen");
      if ("error" in done) return done;
      to = `/campaigns/${draft.from.id}/write?language=${done.language}`;
    }
  } catch (err) {
    return actionError(err, "The translation could not be used. Try again.");
  }
  revalidatePath(`/studio/drafts/${draftId}`);
  redirect(to);
}

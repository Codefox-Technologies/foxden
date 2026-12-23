"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { instructionsStarter } from "@/lib/pages/instructions-start";
import { copyTemplate } from "@/lib/templates/copy";

/** `copyTemplate` checks the edit right, the quota and the space's templates switch again. */
export async function writeInstructionsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let pageId: string;
  try {
    const viewer = viewerOf(await requireActionUser());
    const spaceId = String(form.get("spaceId") ?? "");
    const starter = await instructionsStarter(getDb(), viewer, spaceId);
    if (!starter) return { error: "There is no template to start the instructions from here. A manager can have an AI add the starter templates (add_starter_templates)." };
    const copied = await copyTemplate(viewer, { templateId: starter.id, spaceId, parentId: null, title: null });
    if (!copied.ok) return { error: copied.message };
    pageId = copied.pageId;
  } catch (err) {
    return actionError(err, "Could not start the instructions.");
  }
  revalidatePath("/", "layout");
  redirect(`/p/${pageId}?made=1`);
}

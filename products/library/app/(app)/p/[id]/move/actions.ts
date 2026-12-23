"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { bulkState, type BulkState } from "@/lib/bulk";
import { rewriteLinksToMoved } from "@/lib/links/rename";
import { moveManyToSpace, moveToSpace } from "@/lib/write/move";

/**
 * The move re-checks both rights itself. Links by title that named the old space are then rewritten, where
 * the mover can edit them.
 */
export async function moveToSpaceAction(_prev: ActionState, form: FormData): Promise<ActionState & { href?: string }> {
  const pageId = String(form.get("pageId") ?? "");
  let narrowed = 0;
  try {
    const user = await requireActionUser();
    const spaceId = String(form.get("spaceId") ?? "");
    const result = await moveToSpace({ person: { ...viewerOf(user), kind: user.kind }, pageId, spaceId, withHistory: form.get("withHistory") === "on" }, getDb());
    if (!result.ok) return { error: result.message };
    if (result.linksLeft) ({ narrowed } = await rewriteLinksToMoved(getDb(), viewerOf(user), { spaceId, links: result.linksLeft }));
  } catch (err) {
    return actionError(err, "Could not move the page.");
  }
  revalidatePath("/", "layout");
  if (narrowed) {
    const pages = narrowed === 1 ? "1 page" : `${narrowed} pages`;
    return { ok: true, href: `/p/${pageId}`, notice: `Moved. Links to it in ${pages} were left as they were, because not everyone who reads them can open its new space: they show as not written yet.` };
  }
  redirect(`/p/${pageId}`);
}

export async function moveManyToSpaceAction(pageIds: string[], spaceId: string, withHistory: boolean): Promise<BulkState> {
  try {
    const user = await requireActionUser();
    const outcome = await moveManyToSpace({ person: { ...viewerOf(user), kind: user.kind }, pageIds, spaceId, withHistory }, getDb());
    revalidatePath("/", "layout");
    return bulkState(outcome, "Could not move the page.");
  } catch (err) {
    return actionError(err, "Could not move the pages.");
  }
}

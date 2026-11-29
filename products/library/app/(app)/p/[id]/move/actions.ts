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
 * Moves a page, with the pages under it, to another space (§8.1); the move re-checks both rights itself. The links to
 * it by title that named the space it left are then rewritten to name its new one, where the mover can edit them.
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
  // Links left by the narrowing now say "not written yet" (owner's soft-launch checks: they broke without a word). The
  // form says so, then opens the page; with none, the page opens at once.
  if (narrowed) {
    const pages = narrowed === 1 ? "1 page" : `${narrowed} pages`;
    return { ok: true, href: `/p/${pageId}`, notice: `Moved. Links to it in ${pages} were left as they were, because not everyone who reads them can open its new space: they show as not written yet.` };
  }
  redirect(`/p/${pageId}`);
}

/** A list's picked pages to another space (its bulk bar), each moved as the form above moves one, with every check it makes. */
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

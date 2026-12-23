"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { briefNow } from "@/lib/brain/brief/upcoming";
import { askForPage, PAGE_FLOOR_MS } from "@/lib/brain/page/keep";
import { getDb } from "@/lib/db/client";

/** lib/brain/* checks who may, and the brain writes the page as itself. */

export async function briefMeAction(spaceId: string): Promise<ActionState & { href?: string }> {
  try {
    const user = await requireActionUser();
    const done = await briefNow(getDb(), viewerOf(user), spaceId);
    if (done.status === "made") {
      revalidatePath("/", "layout");
      return { ok: true, href: done.pageId && !done.proposalId ? `/p/${done.pageId}` : (done.reviewPath ?? undefined), notice: done.kept ? "The briefing has lines a person changed, so it was left as they made them." : done.proposalId ? "Briefing ready for a person here to accept." : "Briefing ready." };
    }
    if (done.status === "skipped" && done.why === "ran") return { ok: true, href: done.pageId ? `/p/${done.pageId}` : undefined };
    return { error: done.words };
  } catch (err) {
    return actionError(err, "Could not make the briefing.");
  }
}

export async function refreshOverviewAction(spaceId: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const asked = await askForPage(getDb(), viewerOf(user), spaceId);
    if (!asked.queued) return { error: asked.words };
    const minutes = Math.max(0, Math.ceil((asked.runAt.getTime() - Date.now()) / 60_000));
    return { ok: true, notice: minutes < 1 ? "Queued: the brain refreshes this page in a minute or two." : `Queued: the brain refreshes this page in about ${Math.min(minutes, PAGE_FLOOR_MS / 60_000)} minutes, after its last run here.` };
  } catch (err) {
    return actionError(err, "Could not ask for the page to be refreshed.");
  }
}

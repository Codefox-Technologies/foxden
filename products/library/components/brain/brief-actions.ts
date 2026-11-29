"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { briefNow } from "@/lib/brain/brief/upcoming";
import { askForPage, PAGE_FLOOR_MS } from "@/lib/brain/page/keep";
import { setOrgBrain } from "@/lib/brain/settings";
import { getDb } from "@/lib/db/client";

/**
 * A client space's "Brief me" and the briefings card on Settings, Brain (B4). lib/brain/* checks who
 * may (the space's editors ask; a person admin sets the options) and the brain writes the page as itself.
 */

/** Asks for the space's briefing now; answers how it went, or why there is none. The live briefing opens after. */
export async function briefMeAction(spaceId: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const done = await briefNow(getDb(), viewerOf(user), spaceId);
    if (done.status === "made") {
      revalidatePath("/", "layout");
      return { ok: true, notice: done.kept ? "The briefing has lines a person changed, so it was left as they made them." : done.proposalId ? "Briefing ready for a person here to accept." : "Briefing ready." };
    }
    if (done.status === "skipped" && done.why === "ran") return { ok: true };
    return { error: done.words };
  } catch (err) {
    return actionError(err, "Could not make the briefing.");
  }
}

/** The briefings' own options, for the organisation: how long before a meeting, and the folder's title. */
export async function setBriefOptionsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const options: Record<string, unknown> = {};
    const lead = String(form.get("leadMinutes") ?? "").trim();
    if (lead) options.leadMinutes = Number(lead);
    const folder = String(form.get("folder") ?? "").trim();
    if (folder) options.folder = folder;
    const changed = await setOrgBrain(getDb(), viewerOf(user), "brief", { options });
    revalidatePath("/settings/brain");
    return { ok: true, notice: changed ? "Saved. The next briefing follows it." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "Could not change the briefings.");
  }
}

/** An overview page's Refresh (H6), its space's editors': queues the brain's next run there and answers at once. */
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

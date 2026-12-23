"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { setSpikeAlert } from "@/lib/analytics/alerts";
import { fetchCountryFileNow } from "@/lib/analytics/geo-update";
import { addResultsNote, removeResultsNote } from "@/lib/analytics/notes";
import { COLLECT_AUTO } from "@/lib/analytics/site-collect";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { updateShortLink } from "@/lib/pages/links";
import { getTrackedSite, updateTrackedSite } from "@/lib/revenue/sites";
import { SITE_REFUSE } from "@/lib/revenue/words";

/**
 * A person's change, never held. An automatic event's switch is the site's list with that one added or
 * taken out.
 */
export async function saveCollectAction(siteId: string, input: Record<string, unknown>): Promise<ActionState> {
  try {
    const db = getDb();
    const view = await getTrackedSite(db, siteId);
    if (!view) return { error: SITE_REFUSE.notFound(siteId) };
    const collect: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (key === "events" || key === "engagement" || key === "file_endings") collect[key] = value;
      else if ((COLLECT_AUTO as readonly string[]).includes(key)) {
        const now = view.site.collectAuto.filter((k) => k !== key);
        collect.auto = value === true ? [...now, key] : now;
      }
    }
    const done = await updateTrackedSite(db, await requireActionUser(), siteId, { collect }, "screen");
    if (isRefused(done)) return done;
    revalidatePath(`/settings/tracking/${siteId}`);
    return { notice: "Saved." };
  } catch (err) {
    return actionError(err, "That could not be saved. Try again.");
  }
}

/** A manager's, never held. */
export async function saveSpikeAlertAction(siteId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const one = (k: string) => {
      const v = form.get(k);
      return typeof v === "string" ? v : undefined;
    };
    const done = await setSpikeAlert(getDb(), await requireActionUser(), siteId, { on: one("on") === "on", times: one("times"), at_least: one("at_least"), destination_id: one("destination") ?? "" });
    if (isRefused(done)) return done;
    revalidatePath(`/settings/tracking/${siteId}`);
    return { notice: done.on ? "The alert is on." : "The alert is off." };
  } catch (err) {
    return actionError(err, "That could not be saved. Try again.");
  }
}

/**
 * On applies at once; off again is refused while the link is live, since it collects more than people
 * were told when it went live.
 */
export async function saveLinkCountriesAction(linkId: string, input: Record<string, unknown>): Promise<ActionState> {
  try {
    const done = await updateShortLink(getDb(), await requireActionUser(), linkId, { noCountries: input.no_countries });
    if (isRefused(done)) return done;
    revalidatePath(`/links/${linkId}`);
    return { notice: "Saved." };
  } catch (err) {
    return actionError(err, "That could not be saved. Try again.");
  }
}

export async function addResultsNoteAction(siteId: string | null, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await addResultsNote(getDb(), await requireActionUser(), { day: form.get("day"), text: form.get("text"), site_id: siteId });
    if (isRefused(done)) return done;
    revalidatePath("/results/website");
    return { notice: "Note added." };
  } catch (err) {
    return actionError(err, "The note could not be added. Try again.");
  }
}

/** Its writer, or a person who can manage Growth. */
export async function removeResultsNoteAction(noteId: string): Promise<ActionState> {
  try {
    const done = await removeResultsNote(getDb(), await requireActionUser(), noteId);
    if (isRefused(done)) return done;
    revalidatePath("/results/website");
    return { notice: "Note removed." };
  } catch (err) {
    return actionError(err, "The note could not be removed. Try again.");
  }
}

/** A manager's; never held. */
export async function fetchCountryFileAction(): Promise<void> {
  const done = await fetchCountryFileNow(getDb(), await requireActionUser());
  if (isRefused(done)) return;
  revalidatePath("/results/website");
}

"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { turnOffSiteSurvey } from "@/lib/feedback/site-surveys";
import { releaseSiteChange, sendBackSiteChange } from "@/lib/sites/held-changes";
import { setPopup, turnOffPopup, turnOnPopup, type PopupInput } from "@/lib/sites/popup";
import { countSiteVisits } from "@/lib/sites/counting";
import { archiveSite, createSite, readSiteChange, restoreSite, turnOffSite, updateSite, type SiteInput } from "@/lib/sites/sites";
import { sendBackNewSite, turnOnSite } from "@/lib/sites/switched-off";

/**
 * Each is one call to the function a tool calls (`lib/sites/`), so the refusals and activity entries are the
 * same. A person's answer to a tool's ask (send it back, release a change, send a change back) has no tool on
 * purpose.
 */

const where = (id: string) => `/sites/${id}`;
const done = (id: string) => {
  revalidatePath("/sites");
  revalidatePath(where(id));
};

/** A manager's. */
export async function createSiteAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  try {
    const user = await requireActionUser();
    const made = await createSite(getDb(), user, { name: form.get("name"), origins: form.getAll("origins").map(String), privacyUrl: form.get("privacyUrl") }, { via: "screen" });
    if ("error" in made) return made;
    id = made.id;
    // A refusal here does not undo the site: its page says its visits are not counted, with the button to try again.
    if (form.has("count")) await countSiteVisits(getDb(), user, id).catch(() => null);
  } catch (err) {
    return actionError(err, "The site could not be added. Try again.");
  }
  revalidatePath("/sites");
  redirect(where(id));
}

/** A manager's. */
export async function countSiteVisitsAction(id: string): Promise<ActionState> {
  try {
    const counted = await countSiteVisits(getDb(), await requireActionUser(), id);
    if ("error" in counted) return counted;
    done(id);
    revalidatePath("/settings/tracking");
    return { notice: "Saved. Its visits are counted through the same line." };
  } catch (err) {
    return actionError(err, "Counting could not be started. Try again.");
  }
}

/** Only what the section holds changes. */
export async function saveSiteAction(id: string, input: SiteInput): Promise<ActionState & { changed?: string[] }> {
  try {
    const saved = await updateSite(getDb(), await requireActionUser(), id, input, { via: "screen" });
    if ("error" in saved) return saved;
    done(id);
    return { notice: saved.changed.length ? "Saved." : "Nothing changed.", changed: saved.changed };
  } catch (err) {
    return actionError(err, "The site could not be saved. Try again.");
  }
}

/** A manager's, bound to the site and any ask as the page drew them. */
export async function turnOnSiteAction(id: string, fingerprint: string): Promise<ActionState> {
  try {
    const on = await turnOnSite(getDb(), await requireActionUser(), id, { via: "screen", fingerprint });
    if ("error" in on) return on;
    done(id);
    return { notice: "Turned on. Your website shows its forms and guides." };
  } catch (err) {
    return actionError(err, "The site could not be turned on. Try again.");
  }
}

/** Anyone's, never held. */
export async function turnOffSiteAction(id: string): Promise<ActionState> {
  try {
    const off = await turnOffSite(getDb(), await requireActionUser(), id);
    if ("error" in off) return off;
    done(id);
    return { notice: "Switched off. Your website shows nothing from it." };
  } catch (err) {
    return actionError(err, "The site could not be switched off. Try again.");
  }
}

/** Anyone may; nothing holds it. */
export async function archiveSiteAction(id: string): Promise<ActionState> {
  try {
    const gone = await archiveSite(getDb(), await requireActionUser(), id);
    if ("error" in gone) return gone;
    done(id);
    return { notice: "Archived. Your website shows nothing from it." };
  } catch (err) {
    return actionError(err, "The site could not be archived. Try again.");
  }
}

/** It comes back switched off. */
export async function restoreSiteAction(id: string): Promise<ActionState> {
  try {
    const back = await restoreSite(getDb(), await requireActionUser(), id);
    if ("error" in back) return back;
    done(id);
    return { notice: "Brought back, switched off. A person who can manage it turns it on." };
  } catch (err) {
    return actionError(err, "The site could not be brought back. Try again.");
  }
}

/** It stays switched off. A person's act; no tool. */
export async function answerSiteAskAction(id: string, fingerprint: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const back = await sendBackNewSite(getDb(), await requireActionUser(), id, form.get("reason"), { fingerprint });
    if ("error" in back) return back;
    done(id);
    return { notice: "Sent back. It stays switched off." };
  } catch (err) {
    return actionError(err, "The answer could not be saved. Try again.");
  }
}

/** Exactly the change asked for, bound to the card the person saw. A person's act; no tool. */
export async function releaseSiteChangeAction(siteId: string, changeId: string, fingerprint: string): Promise<ActionState> {
  try {
    const released = await releaseSiteChange(getDb(), await requireActionUser(), changeId, { fingerprint }, readSiteChange);
    if ("error" in released) return released;
    done(siteId);
    return { notice: "Released. Your website shows it now." };
  } catch (err) {
    return actionError(err, "The change could not be released. Try again.");
  }
}

/** A person's act; no tool. */
export async function sendBackSiteChangeAction(siteId: string, changeId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const back = await sendBackSiteChange(getDb(), await requireActionUser(), changeId, form.get("reason"));
    if ("error" in back) return back;
    done(siteId);
    return { notice: "Sent back. The site stays as it is." };
  } catch (err) {
    return actionError(err, "The answer could not be saved. Try again.");
  }
}

/** Anyone's. */
export async function setSitePopupAction(id: string, input: PopupInput): Promise<ActionState> {
  try {
    const saved = await setPopup(getDb(), await requireActionUser(), id, input, { via: "screen" });
    if ("error" in saved) return saved;
    done(id);
    return { notice: saved.changed ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The pop-up could not be saved. Try again.");
  }
}

/** Bound to the pop-up as the page drew it. */
export async function turnOnSitePopupAction(id: string, fingerprint: string): Promise<ActionState> {
  try {
    const on = await turnOnPopup(getDb(), await requireActionUser(), id, { via: "screen", fingerprint });
    if ("error" in on) return on;
    done(id);
    return { notice: "Turned on. Your website opens the pop-up as its rules say." };
  } catch (err) {
    return actionError(err, "The pop-up could not be turned on. Try again.");
  }
}

/** Anyone's, never held. */
export async function turnOffSitePopupAction(id: string): Promise<ActionState> {
  try {
    const off = await turnOffPopup(getDb(), await requireActionUser(), id);
    if ("error" in off) return off;
    done(id);
    return { notice: "Turned off. Your website opens it no more." };
  } catch (err) {
    return actionError(err, "The pop-up could not be turned off. Try again.");
  }
}

/** Never held. */
export async function turnOffSiteSurveyAction(id: string): Promise<ActionState> {
  try {
    const done = await turnOffSiteSurvey(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    revalidatePath(`/sites/${done.siteSurvey.siteId}`);
    return { notice: "Turned off. Your website asks it no more." };
  } catch (err) {
    return actionError(err, "It could not be turned off. Try again.");
  }
}

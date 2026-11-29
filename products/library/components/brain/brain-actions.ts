"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { tendNow } from "@/lib/brain/garden/now";
import { setBrainIdentity } from "@/lib/brain/identity";
import { countPastCalls, startLoad, stopLoad } from "@/lib/brain/listen/load";
import { MOMENT_IDS } from "@/lib/brain/moments/registry";
import { setReportReader } from "@/lib/brain/report-readers";
import { brainWords, CAPABILITIES, isCapability, partTitle, setOrgBrain, setSpaceBrain } from "@/lib/brain/settings";
import { getDb } from "@/lib/db/client";

/**
 * Settings, Brain and a space's Brain section (B1). lib/brain/* checks who may (a person admin for the
 * organisation, a space's managers for their space) and audits each change; these only read the form.
 */

const capabilityOf = (form: FormData) => {
  const c = form.get("capability");
  if (!isCapability(c)) throw new Error("That is not a part of the brain.");
  return c;
};

/** One part, for the organisation: on or off, its cap per run, and its own options. */
export async function setBrainPartAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const capability = capabilityOf(form);
    const on = form.get("on") === "on";
    const capRaw = String(form.get("cap") ?? "").trim();
    const cap = capRaw === "" ? null : Number(capRaw);
    const options: Record<string, unknown> = {};
    if (capability === "listen") {
      const folder = String(form.get("folder") ?? "").trim();
      if (folder) options.folder = folder;
      const days = String(form.get("waitingDays") ?? "").trim();
      if (days) options.waitingDays = Number(days);
      const calls = form.get("calls");
      if (typeof calls === "string" && calls) options.calls = calls;
      if (form.has("unmatchedSpaceId")) options.unmatchedSpaceId = String(form.get("unmatchedSpaceId") ?? "") || null;
      // The card always draws it (H3b): unticked is off.
      if (form.has("unmatchedSpaceId")) options.makeSpaces = form.get("makeSpaces") === "on";
    }
    if (capability === "followup") {
      options.onQuestion = form.get("onQuestion") === "on";
      options.onFinished = form.get("onFinished") === "on";
      const hours = String(form.get("quietHours") ?? "").trim();
      if (hours) options.quietHours = Number(hours);
    }
    if (capability === "garden") {
      options.cadence = String(form.get("cadence") ?? "");
      for (const k of ["weekday", "hour", "openMax"]) {
        const v = String(form.get(k) ?? "").trim();
        if (v) options[k] = Number(v);
      }
      options.aiFixes = form.get("aiFixes") === "on";
      options.suggest = form.get("suggest") === "on";
    }
    if (capability === "page") for (const k of ["onCall", "onSent", "daily", "showStage"]) options[k] = form.get(k) === "on";
    if (capability === "moments") for (const m of MOMENT_IDS) options[m] = form.get(`moment:${m}`) === "on";
    const changed = await setOrgBrain(getDb(), viewerOf(user), capability, { on, cap, options });
    revalidatePath("/settings/brain");
    // Named as the screen names it (Settings, Brain's card title), whatever the part's grammatical number.
    const title = partTitle(capability, await brainWords(getDb(), viewerOf(user).organisationId));
    return { ok: true, notice: !changed ? "Nothing changed." : on ? `Saved. ${title}: on.` : `Saved. ${title}: off for everyone here.` };
  } catch (err) {
    return actionError(err, "Could not change the brain.");
  }
}

/** The agent the brain acts as. */
export async function setBrainIdentityAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const changed = await setBrainIdentity(getDb(), viewerOf(user), String(form.get("userId") ?? ""));
    revalidatePath("/settings/brain");
    return { ok: true, notice: changed ? "Saved. The brain acts as that agent from its next run." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "Could not change who the brain acts as.");
  }
}

/** The daily report (0102): a manager chooses an agent that may read it (`reads` on), or removes one. */
export async function setReportReaderAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const reads = form.get("reads") === "on";
    const changed = await setReportReader(getDb(), viewerOf(user), String(form.get("userId") ?? ""), reads);
    revalidatePath("/settings/brain");
    return { ok: true, notice: !changed ? "Nothing changed." : reads ? "Saved. That agent can read the daily report." : "Removed. That agent reads the daily report no more." };
  } catch (err) {
    return actionError(err, "Could not change who reads the daily report.");
  }
}

/** One part, in one space, by its managers. */
export async function setSpaceBrainAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const capability = capabilityOf(form);
    const on = form.get("on") === "on";
    const changed = await setSpaceBrain(getDb(), viewerOf(user), String(form.get("spaceId") ?? ""), capability, on);
    revalidatePath("/", "layout");
    return { ok: true, notice: !changed ? "Nothing changed." : on ? `Saved. ${CAPABILITIES[capability].name}: on in this space.` : `Saved. ${CAPABILITIES[capability].name}: off in this space.` };
  } catch (err) {
    return actionError(err, "Could not change the brain in this space.");
  }
}

/** Loading past calls (H3): the dry run. Arctic says how many it would send; nothing is sent. */
export async function countPastCallsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const since = String(form.get("since") ?? "").trim() || null;
    const viewer = viewerOf(user);
    const counted = await countPastCalls(getDb(), viewer, since);
    revalidatePath("/settings/brain");
    return { ok: true, notice: `Arctic would send ${counted.total} ${counted.total === 1 ? "call" : "calls"}. Nothing has been sent.` };
  } catch (err) {
    return actionError(err, "Could not count past calls.");
  }
}

/** A person starts the load they counted. */
export async function startPastCallsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const viewer = viewerOf(user);
    const started = await startLoad(getDb(), viewer, String(form.get("loadId") ?? ""));
    revalidatePath("/settings/brain");
    return { ok: true, notice: started.status === "done" ? "Nothing to send." : "Loading. Calls arrive a page at a time, and are filed as live calls are." };
  } catch (err) {
    return actionError(err, "Could not start loading past calls.");
  }
}

/** Stops a load, or drops a count nobody started. */
export async function stopPastCallsAction(_prev: ActionState, _form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const viewer = viewerOf(user);
    const stopped = await stopLoad(getDb(), viewer);
    revalidatePath("/settings/brain");
    return { ok: true, notice: stopped ? "Stopped. What Arctic already sent is filed." : "Nothing was loading." };
  } catch (err) {
    return actionError(err, "Could not stop loading past calls.");
  }
}

/** "Tend this space now", an admin's: the gardener tends the space once, outside its schedule (lib/brain/garden/now.ts). */
export async function tendNowAction(spaceId: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const asked = await tendNow(getDb(), viewerOf(user), spaceId);
    if (asked.status === "refused") return { error: asked.words };
    revalidatePath("/", "layout");
    return { ok: true, notice: asked.already ? "The gardener is already asked to tend this space; it starts shortly." : "The gardener tends this space shortly. Its managers get its note when it is done." };
  } catch (err) {
    return actionError(err, "Could not ask the gardener to tend this space.");
  }
}

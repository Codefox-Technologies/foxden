"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { setBrainIdentity } from "@/lib/brain/identity";
import { isMoment, MOMENT_IDS, momentOptions, MOMENTS } from "@/lib/brain/moments/registry";
import { brainWords, isCapability, orgSwitch, partTitle, setOrgBrain } from "@/lib/brain/settings";
import { getDb } from "@/lib/db/client";
import { setHybridOn } from "@/lib/search/hybrid-settings";
import { setAskOn } from "@/lib/suite/settings";

/** The functions called check who may and audit each change; these only read what was flipped. */

const isOn = (form: FormData) => form.get("on") === "on";

export async function setAskOnAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const on = isOn(form);
    const changed = await setAskOn(getDb(), viewerOf(await requireActionUser()), on);
    revalidatePath("/", "layout");
    return { ok: true, notice: !changed ? "Nothing changed." : on ? "Saved. People can ask questions of the pages they can read." : "Saved. Ask is off for everyone here." };
  } catch (err) {
    return actionError(err, "Could not change whether people can ask.");
  }
}

export async function setHybridOnAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const on = isOn(form);
    const changed = await setHybridOn(getDb(), viewerOf(await requireActionUser()), on);
    revalidatePath("/", "layout");
    return { ok: true, notice: !changed ? "Nothing changed." : on ? "Saved. Search finds pages by meaning as well as by words." : "Saved. Search ranks pages by words alone." };
  } catch (err) {
    return actionError(err, "Could not change how search ranks pages.");
  }
}

export async function setPartAction(part: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    if (!isCapability(part)) throw new Error("That is not something AI does here.");
    const on = isOn(form);
    const changed = await setOrgBrain(getDb(), viewer, part, { on });
    revalidatePath("/settings/ai");
    const title = partTitle(part, await brainWords(getDb(), viewer.organisationId));
    return { ok: true, notice: !changed ? "Nothing changed." : `Saved. ${title}: ${on ? "on" : "off for everyone here"}.` };
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
}

export async function setPartChoiceAction(choice: "matched" | "makeSpaces" | "showStage", _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    const on = isOn(form);
    const changed =
      choice === "matched"
        ? await setOrgBrain(getDb(), viewer, "listen", { options: { calls: on ? "matched" : "shared" } })
        : choice === "makeSpaces"
          ? await setOrgBrain(getDb(), viewer, "listen", { options: { makeSpaces: on } })
          : await setOrgBrain(getDb(), viewer, "page", { options: { showStage: on } });
    revalidatePath("/settings/ai");
    return { ok: true, notice: changed ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
}

export async function setMomentAction(moment: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    if (!isMoment(moment)) throw new Error("That is not something AI does here.");
    const on = isOn(form);
    const part = await orgSwitch(getDb(), viewer.organisationId, "moments");
    const was = momentOptions(part.options);
    const options = Object.fromEntries(MOMENT_IDS.map((m) => [m, m === moment ? on : part.on && was[m]]));
    const changed = await setOrgBrain(getDb(), viewer, "moments", { on: Object.values(options).some(Boolean), options });
    revalidatePath("/settings/ai");
    return { ok: true, notice: !changed ? "Nothing changed." : `Saved. ${MOMENTS[moment].name}: ${on ? "on" : "off for everyone here"}.` };
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
}

export async function setUnmatchedSpaceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    const changed = await setOrgBrain(getDb(), viewer, "listen", { options: { unmatchedSpaceId: String(form.get("spaceId") ?? "") || null } });
    revalidatePath("/settings/ai");
    return { ok: true, notice: changed ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "Could not save where those calls go.");
  }
}

export async function setAgentAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const changed = await setBrainIdentity(getDb(), viewerOf(await requireActionUser()), String(form.get("userId") ?? ""));
    revalidatePath("/settings/ai");
    return { ok: true, notice: changed ? "Saved. It acts as that agent from now on." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "Could not change who it acts as.");
  }
}

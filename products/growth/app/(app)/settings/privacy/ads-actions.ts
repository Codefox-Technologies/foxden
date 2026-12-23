"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { releaseAdsQuestion, sendBackAdsQuestion, updateAdsSettings } from "@/lib/paid/permission";

const field = (form: FormData, name: string): string | undefined => (form.has(name) ? String(form.get(name) ?? "") : undefined);

export async function saveAdsSettingsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await updateAdsSettings(
      getDb(),
      await requireActionUser(),
      {
        audienceRule: field(form, "audience_rule"),
        conversionRule: field(form, "conversion_rule"),
        question: field(form, "question"),
      },
      "screen",
    );
    if (isRefused(done)) return done;
    revalidatePath("/settings/privacy");
    return { ok: true, notice: done.changed.length ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The ads settings could not be saved. Try again.");
  }
}

export async function saveAdsSwitchAction(input: Record<string, boolean>): Promise<ActionState> {
  try {
    const done = await updateAdsSettings(getDb(), await requireActionUser(), { yesNamesOnly: input.yes_names_only, leaveOutEea: input.leave_out_eea, clickIdsYesOnly: input.click_ids_yes_only, metaLimitedDataUse: input.meta_limited_data_use }, "screen");
    if (isRefused(done)) return done;
    revalidatePath("/settings/privacy");
    return { ok: true, notice: done.changed.length ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The ads settings could not be saved. Try again.");
  }
}

/** A person's, bound to the words as they looked at them. */
export async function releaseQuestionAction(fingerprint: string): Promise<ActionState> {
  try {
    const done = await releaseAdsQuestion(getDb(), await requireActionUser(), fingerprint);
    if (isRefused(done)) return done;
    revalidatePath("/settings/privacy");
    revalidatePath("/");
    return { ok: true, notice: `Released: the question is version ${done.version} on every form that asks and the preferences page.` };
  } catch (err) {
    return actionError(err, "The words could not be released. Try again.");
  }
}

export async function sendBackQuestionAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendBackAdsQuestion(getDb(), await requireActionUser(), form.get("fingerprint"), form.get("reason"));
    if (isRefused(done)) return done;
    revalidatePath("/settings/privacy");
    revalidatePath("/");
    return { ok: true, notice: "Sent back, with your reason." };
  } catch (err) {
    return actionError(err, "The words could not be sent back. Try again.");
  }
}

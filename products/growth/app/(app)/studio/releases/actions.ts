"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { checkRelease, requestRelease, setReleaseSettings } from "@/lib/studio/corsac/releases";
import { RELEASE_COPY } from "@/lib/studio/corsac/words";

/** A person's act, with no tool: it emails the customer. */
export async function requestReleaseAction(testimonialId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const done = await requestRelease(getDb(), user, testimonialId, { name: form.get("name"), email: form.get("email") });
    if ("error" in done) return { error: done.error };
    revalidatePath(`/reviews/testimonials/${testimonialId}`);
    return { ok: true, notice: `${RELEASE_COPY.state.sent}: the release was emailed to ${done.signerEmail}.` };
  } catch (err) {
    return actionError(err, "The release could not be sent. Try again.");
  }
}

export async function checkReleaseAction(testimonialId: string): Promise<ActionState> {
  try {
    await requireActionUser();
    const done = await checkRelease(getDb(), testimonialId);
    if ("error" in done) return { error: done.error };
    revalidatePath(`/reviews/testimonials/${testimonialId}`);
    return { ok: true, notice: RELEASE_COPY.state[done.state] };
  } catch (err) {
    return actionError(err, "The release could not be checked. Try again.");
  }
}

export async function saveReleaseSettingsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const done = await setReleaseSettings(getDb(), user, {
      templateId: form.get("template_id"),
      role: form.get("role"),
      wordsField: form.get("words_field"),
      nameField: form.get("name_field"),
      withdrawField: form.get("withdraw_field"),
    });
    if ("error" in done) return { error: done.error };
    revalidatePath("/settings/studio");
    return { ok: true, notice: `Ready: ${done.title}.` };
  } catch (err) {
    return actionError(err, "The release settings could not be saved. Try again.");
  }
}

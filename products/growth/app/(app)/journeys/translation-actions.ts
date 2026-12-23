"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { translationVersion } from "@/lib/campaigns/translations";
import { getDb } from "@/lib/db/client";
import type { EmailDocument } from "@/lib/design/document";
import { removeStepTranslation, sendStepTranslationTest, setStepTranslation, setStepTranslationReady } from "@/lib/journeys/step-translations";
import { languageLabel } from "@/lib/languages/codes";

/**
 * Written on the journey's draft and live with its publish, the held release every change of a journey has.
 * Marking ready is a person's, nobody else's.
 */
const where = (id: string, stepId: string) => `/journeys/${id}/emails/${stepId}`;
const named = (code: string) => languageLabel(code).replace(/ \(.*\)$/, "");

export async function startJourneyTranslationAction(id: string, stepId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const language = String(form.get("language") ?? "");
  let to: string;
  try {
    const done = await setStepTranslation(getDb(), await requireActionUser(), { journeyId: id, stepId, language, from: "copy" }, "screen");
    if ("error" in done) return done;
    to = `${where(id, stepId)}?language=${done.language}`;
  } catch (err) {
    return actionError(err, "The translation could not be made. Try again.");
  }
  revalidatePath(where(id, stepId));
  redirect(to);
}

/** Answers its version, which Mark ready carries. */
export async function saveJourneyTranslationAction(id: string, stepId: string, language: string, input: { document: EmailDocument; name?: string; subject?: string }): Promise<ActionState<{ version?: string }>> {
  try {
    const done = await setStepTranslation(getDb(), await requireActionUser(), { journeyId: id, stepId, language, document: input.document, ...(input.subject !== undefined ? { subject: input.subject } : {}) }, "screen");
    if ("error" in done) return done;
    revalidatePath(where(id, stepId));
    return { notice: `Saved the ${named(language)} translation.`, version: translationVersion(done) };
  } catch (err) {
    return actionError(err, "The translation could not be saved. Try again.");
  }
}

/** Bound to the version the person read. */
export async function readyJourneyTranslationAction(id: string, stepId: string, language: string, ready: boolean, version: string | null): Promise<ActionState<{ version?: string }>> {
  try {
    const done = await setStepTranslationReady(getDb(), await requireActionUser(), { journeyId: id, stepId, language, ready, version }, "screen");
    if ("error" in done) return done;
    revalidatePath(where(id, stepId));
    return { notice: ready ? `The ${named(language)} translation is ready: it goes live when the journey is published.` : `The ${named(language)} translation is a draft again.`, version: translationVersion(done) };
  } catch (err) {
    return actionError(err, "The translation could not be changed. Try again.");
  }
}

export async function sendJourneyTranslationTestAction(id: string, stepId: string, language: string, input: { document?: EmailDocument; senderId?: string; show?: string[] | "every"; asContactId?: string }): Promise<ActionState> {
  try {
    const done = await sendStepTranslationTest(getDb(), await requireActionUser(), id, stepId, language, { document: input.document, senderId: input.senderId, show: input.show, asContactId: input.asContactId });
    if ("error" in done) return done;
    return { notice: done.outcome === "captured" ? `The ${named(language)} test went to this server's test mailbox, as ${done.to}.` : `A test of the ${named(language)} translation is on its way to ${done.to}, from ${done.sender.email}.` };
  } catch (err) {
    return actionError(err, "The test could not be sent. Try again.");
  }
}

export async function removeJourneyTranslationAction(id: string, stepId: string, language: string): Promise<ActionState> {
  try {
    const done = await removeStepTranslation(getDb(), await requireActionUser(), { journeyId: id, stepId, language });
    if ("error" in done) return done;
    revalidatePath(where(id, stepId));
    return { notice: done.removed ? `Removed the ${named(language)} translation.` : "It was gone already." };
  } catch (err) {
    return actionError(err, "The translation could not be removed. Try again.");
  }
}

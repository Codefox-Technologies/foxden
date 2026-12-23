"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { removeCampaignTranslation, sendCampaignTranslationTest, setCampaignTranslation, setCampaignTranslationReady, translationVersion } from "@/lib/campaigns/translations";
import { getDb } from "@/lib/db/client";
import type { EmailDocument } from "@/lib/design/document";
import { languageLabel } from "@/lib/languages/codes";
import { draftTranslation } from "@/lib/studio/translate";

/** Nothing is sent, and marking ready is a person's, nobody else's: the send's own ask stands over all of it. */
const where = (id: string) => `/campaigns/${id}`;
const named = (code: string) => languageLabel(code).replace(/ \(.*\)$/, "");

export async function startCampaignTranslationAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const language = String(form.get("language") ?? "");
  let to: string;
  try {
    const by = await requireActionUser();
    if (form.get("how") === "studio") {
      const done = await draftTranslation(getDb(), by, { kind: "campaign", id, language }, { via: "screen" });
      if ("error" in done) return { error: done.error };
      to = `/studio/drafts/${done.id}`;
    } else {
      const done = await setCampaignTranslation(getDb(), by, { campaignId: id, language, from: "copy" }, "screen");
      if ("error" in done) return done;
      to = `/campaigns/${id}/write?language=${done.language}`;
    }
  } catch (err) {
    return actionError(err, "The translation could not be made. Try again.");
  }
  revalidatePath(where(id));
  redirect(to);
}

/**
 * Answers the translation's version after the save, which Mark ready then carries: the person read what they
 * saved.
 */
export async function saveCampaignTranslationAction(id: string, language: string, input: { document: EmailDocument; name?: string; subject?: string }): Promise<ActionState<{ version?: string }>> {
  try {
    const done = await setCampaignTranslation(getDb(), await requireActionUser(), { campaignId: id, language, document: input.document, ...(input.subject !== undefined ? { subject: input.subject } : {}) }, "screen");
    if ("error" in done) return done;
    revalidatePath(where(id));
    return { notice: `Saved the ${named(language)} translation.`, version: translationVersion(done) };
  } catch (err) {
    return actionError(err, "The translation could not be saved. Try again.");
  }
}

/**
 * A person's word that they read it, bound to the version the editor was drawn with (or their own save left), so
 * words written since are never readied unread.
 */
export async function readyCampaignTranslationAction(id: string, language: string, ready: boolean, version: string | null): Promise<ActionState<{ version?: string }>> {
  try {
    const done = await setCampaignTranslationReady(getDb(), await requireActionUser(), { campaignId: id, language, ready, version }, "screen");
    if ("error" in done) return done;
    revalidatePath(where(id));
    revalidatePath(`/campaigns/${id}/write`);
    return { notice: ready ? `The ${named(language)} translation is ready: it rides when the email starts.` : `The ${named(language)} translation is a draft again.`, version: translationVersion(done) };
  } catch (err) {
    return actionError(err, "The translation could not be changed. Try again.");
  }
}

export async function sendCampaignTranslationTestAction(id: string, language: string, input: { document?: EmailDocument; senderId?: string; show?: string[] | "every"; asContactId?: string }): Promise<ActionState> {
  try {
    const done = await sendCampaignTranslationTest(getDb(), await requireActionUser(), id, language, { document: input.document, senderId: input.senderId, show: input.show, asContactId: input.asContactId });
    if ("error" in done) return done;
    return { notice: done.outcome === "captured" ? `The ${named(language)} test went to this server's test mailbox, as ${done.to}.` : `A test of the ${named(language)} translation is on its way to ${done.to}, from ${done.sender.email}.` };
  } catch (err) {
    return actionError(err, "The test could not be sent. Try again.");
  }
}

export async function removeCampaignTranslationAction(id: string, language: string): Promise<ActionState> {
  try {
    const done = await removeCampaignTranslation(getDb(), await requireActionUser(), { campaignId: id, language });
    if ("error" in done) return done;
    revalidatePath(where(id));
    return { notice: done.removed ? `Removed the ${named(language)} translation.` : "It was gone already." };
  } catch (err) {
    return actionError(err, "The translation could not be removed. Try again.");
  }
}

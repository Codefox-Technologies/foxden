"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { setStudioSettings, STUDIO_SOURCES } from "@/lib/studio/settings";
import { restoreVoice, setVoice } from "@/lib/studio/voice";
import { proposeVoiceFromSite, type VoiceProposal } from "@/lib/studio/voice-from-site";
import { VOICE_FROM_SITE } from "@/lib/studio/words";

export type VoiceState = ActionState & { version?: number | null; before?: number | null };

const examplesOf = (form: FormData) =>
  form
    .getAll("example_text")
    .map((text, i) => ({ label: String(form.getAll("example_label")[i] ?? ""), text: String(text) }));

/** Answers the version saved and the one before it, for Undo. */
export async function saveVoiceAction(_prev: VoiceState, form: FormData): Promise<VoiceState> {
  try {
    const before = form.get("version") ? Number(form.get("version")) : null;
    const done = await setVoice(getDb(), await requireActionUser(), {
      tone: String(form.get("tone") ?? ""),
      useWords: form.getAll("use_words").map(String),
      avoidWords: form.getAll("avoid_words").map(String),
      signOff: String(form.get("sign_off") ?? ""),
      examples: examplesOf(form),
      hashtags: form.getAll("hashtags").map(String),
    });
    if (isRefused(done)) return done;
    revalidatePath("/settings/studio");
    return done.changed ? { ok: true, notice: `Saved as version ${done.version}.`, version: done.version, before } : { ok: true, notice: "Nothing changed." };
  } catch (err) {
    return actionError(err, "The brand voice could not be saved. Try again.");
  }
}

export async function undoVoiceAction(version: number): Promise<VoiceState> {
  try {
    const done = await restoreVoice(getDb(), await requireActionUser(), version);
    if (isRefused(done)) return done;
    revalidatePath("/settings/studio");
    return { ok: true, notice: done.changed ? `Put back: saved as version ${done.version}.` : "Nothing changed.", version: done.version };
  } catch (err) {
    return actionError(err, "The brand voice could not be put back. Try again.");
  }
}

/** It saves nothing and revalidates nothing: only the form's Save writes a voice. */
export async function proposeVoiceFromSiteAction(address: string): Promise<{ error?: string; proposal?: VoiceProposal; pages?: Array<{ url: string; title: string; words: number }>; host?: string }> {
  try {
    const done = await proposeVoiceFromSite(getDb(), await requireActionUser(), { address });
    if ("error" in done) return { error: done.error };
    return { proposal: done.proposal, pages: done.pages, host: done.host };
  } catch (err) {
    return actionError(err, VOICE_FROM_SITE.failed);
  }
}

/** Each switch posts its source's value. */
export async function saveStudioSettingsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const input = Object.fromEntries(STUDIO_SOURCES.filter((s) => form.has(`${s}_shown`)).map((s) => [s, form.getAll(s).map(String).at(-1) === "on"]));
    const done = await setStudioSettings(getDb(), await requireActionUser(), input);
    if (isRefused(done)) return done;
    revalidatePath("/settings/studio");
    revalidatePath("/studio");
    return { ok: true, notice: done.changed.length ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The setting could not be saved. Try again.");
  }
}

export async function savePicturesLineAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await setStudioSettings(getDb(), await requireActionUser(), { sayAiPictures: form.getAll("say_ai_pictures").map(String).at(-1) === "on" });
    if (isRefused(done)) return done;
    revalidatePath("/settings/studio");
    return { ok: true, notice: done.changed.length ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The setting could not be saved. Try again.");
  }
}

export async function saveQuotesRuleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await setStudioSettings(getDb(), await requireActionUser(), { quotesNeedRelease: form.getAll("quotes_need_release").map(String).at(-1) === "on" });
    if (isRefused(done)) return done;
    revalidatePath("/settings/studio");
    return { ok: true, notice: done.changed.length ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The setting could not be saved. Try again.");
  }
}

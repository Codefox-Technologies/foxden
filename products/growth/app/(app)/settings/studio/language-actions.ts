"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { languageLabel } from "@/lib/languages/codes";
import { setLanguages } from "@/lib/languages/languages";
import { setFooterWords } from "@/lib/languages/footer";

async function change(input: { add?: string; remove?: string; default?: string }, said: (changed: boolean) => string): Promise<ActionState> {
  const done = await setLanguages(getDb(), await requireActionUser(), input);
  if (isRefused(done)) return done;
  revalidatePath("/settings/studio");
  return { ok: true, notice: said(done.changed.length > 0) };
}

export async function turnOnLanguageAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const code = String(form.get("language") ?? "");
    return await change({ add: code }, (changed) => (changed ? `${languageLabel(code)} is on.` : "It was on already."));
  } catch (err) {
    return actionError(err, "The language could not be turned on. Try again.");
  }
}

/** Refused while anything is written in it. */
export async function turnOffLanguageAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const code = String(form.get("language") ?? "");
    return await change({ remove: code }, (changed) => (changed ? `${languageLabel(code)} is off.` : "It was off already."));
  } catch (err) {
    return actionError(err, "The language could not be turned off. Try again.");
  }
}

export async function saveFooterWordsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const code = String(form.get("language") ?? "");
    const done = await setFooterWords(getDb(), await requireActionUser(), { language: code, why: form.get("why"), unsubscribe: form.get("unsubscribe") });
    if (isRefused(done)) return done;
    revalidatePath("/settings/studio");
    return { ok: true, notice: done.changed ? `Saved the ${languageLabel(code).replace(/ \(.*\)$/, "")} footer words.` : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The footer words could not be saved. Try again.");
  }
}

export async function setDefaultLanguageAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const code = String(form.get("language") ?? "");
    return await change({ default: code }, (changed) => (changed ? `${languageLabel(code)} is the default.` : "Nothing changed."));
  } catch (err) {
    return actionError(err, "The default could not be changed. Try again.");
  }
}

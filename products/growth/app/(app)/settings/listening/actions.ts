"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { removeForgottenAuthor } from "@/lib/listening/forget";
import { updateListeningSettings, type ListeningSettingsInput } from "@/lib/listening/settings";

/** Only the fields the form sent. */
const FIELDS = ["watch_items_limit", "watch_words_limit", "keep_days", "answer_by", "reply_line_minutes", "breach_minutes", "ai_month_limit_usd", "ai_daily_per_item"] as const;

export async function saveListeningSettingsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const input: ListeningSettingsInput = Object.fromEntries(FIELDS.filter((f) => form.has(f)).map((f) => [f, String(form.get(f))]));
    if (form.has("intents")) input.intents = String(form.get("intents")).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    // A switch posts only when it is on; its hidden field says it was drawn, so its absence is "off".
    for (const name of ["ai_on", "export_leave_out_who", "authors_name_only"] as const) if (form.has(`${name}_shown`)) input[name] = form.getAll(name).map(String).at(-1) === "on";
    const done = await updateListeningSettings(getDb(), await requireActionUser(), input);
    if (isRefused(done)) return done;
    revalidatePath("/settings/listening");
    revalidatePath("/settings/privacy");
    if (form.has("watch_items_limit") || form.has("watch_words_limit")) revalidatePath("/listening");
    return { ok: true, notice: done.changed.length ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The settings could not be saved. Try again.");
  }
}

export async function removeForgottenAuthorAction(authorKey: string): Promise<ActionState> {
  try {
    const done = await removeForgottenAuthor(getDb(), await requireActionUser(), authorKey);
    if (isRefused(done)) return done;
    revalidatePath("/settings/listening");
    return { ok: true, notice: "Their posts are collected again." };
  } catch (err) {
    return actionError(err, "That could not be done. Try again.");
  }
}

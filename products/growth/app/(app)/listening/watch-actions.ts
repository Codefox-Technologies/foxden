"use server";

import { revalidatePath } from "next/cache";
import { actionError } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { createWatchItem, updateWatchItem, type WatchInput } from "@/lib/listening/watch";
import { WATCH_COPY } from "@/lib/listening/words";
import type { WatchFormState } from "@/components/listening/WatchForm";

/** Only the fields the form drew; a list field drawn empty is an empty list. */
function inputOf(form: FormData): WatchInput {
  const shown = new Set(String(form.get("fields_shown") ?? "").split(",").filter(Boolean));
  const list = (name: string) => form.getAll(name).map(String).filter((v) => v.trim());
  return {
    ...(shown.has("kind") ? { kind: String(form.get("kind") ?? "") } : {}),
    ...(shown.has("name") ? { name: String(form.get("name") ?? "") } : {}),
    ...(shown.has("terms") ? { terms: list("terms") } : {}),
    ...(shown.has("rule_out") ? { rule_out: list("rule_out") } : {}),
    ...(shown.has("account_ids") ? { account_ids: list("account_ids") } : {}),
    ...(shown.has("languages") ? { languages: list("languages") } : {}),
    ...(shown.has("sources") ? { sources: list("sources") } : {}),
    ...(shown.has("to_inbox") && form.get("to_inbox") === "intents" ? { inbox_intents: form.getAll("inbox_intents").map(String) } : {}),
    ...(shown.has("to_inbox") ? { to_inbox: String(form.get("to_inbox") ?? "") } : {}),
  };
}

export async function createWatchItemAction(_prev: WatchFormState, form: FormData): Promise<WatchFormState> {
  try {
    const done = await createWatchItem(getDb(), await requireActionUser(), inputOf(form));
    if (isRefused(done)) return done;
    revalidatePath("/listening");
    return { ok: true, href: "/listening" };
  } catch (err) {
    return actionError(err, "The watch item could not be saved. Try again.");
  }
}

export async function updateWatchItemAction(id: string, _prev: WatchFormState, form: FormData): Promise<WatchFormState> {
  try {
    const done = await updateWatchItem(getDb(), await requireActionUser(), id, inputOf(form));
    if (isRefused(done)) return done;
    revalidatePath("/listening");
    return { ok: true, notice: done.changed.length ? WATCH_COPY.saved : WATCH_COPY.nothingChanged };
  } catch (err) {
    return actionError(err, "The watch item could not be saved. Try again.");
  }
}

export async function setWatchStateAction(id: string, state: "on" | "paused" | "archived"): Promise<WatchFormState> {
  try {
    const done = await updateWatchItem(getDb(), await requireActionUser(), id, { state });
    if (isRefused(done)) return done;
    revalidatePath("/listening");
    return { ok: true, notice: state === "paused" ? WATCH_COPY.paused : state === "archived" ? WATCH_COPY.archived : WATCH_COPY.saved, ...(state === "archived" ? { href: "/listening" } : {}) };
  } catch (err) {
    return actionError(err, "The watch item could not be changed. Try again.");
  }
}

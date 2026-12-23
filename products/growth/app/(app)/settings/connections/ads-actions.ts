"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { checkZernioKey, setZernioKey, useSocialZernioKey } from "@/lib/paid/apps";

/** Settings, Connections' Zernio card: each hands over or uses the company's key, so a person's only. */
const finish = (v: object, notice: string): ActionState => {
  if (isRefused(v)) return v;
  revalidatePath("/settings/connections");
  revalidatePath("/ads");
  return { ok: true, notice };
};

export async function saveZernioKeyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    return finish(await setZernioKey(getDb(), await requireActionUser(), { key: form.get("key") }), "Saved. The key is kept sealed and never shown again.");
  } catch (err) {
    return actionError(err, "The key could not be saved. Try again.");
  }
}

export async function useSocialZernioKeyAction(_prev: ActionState, _form: FormData): Promise<ActionState> {
  try {
    return finish(await useSocialZernioKey(getDb(), await requireActionUser()), "Saved. Ads use the posting service's key.");
  } catch (err) {
    return actionError(err, "The key could not be used. Try again.");
  }
}

export async function checkZernioKeyAction(_prev: ActionState, _form: FormData): Promise<ActionState> {
  try {
    const done = await checkZernioKey(getDb(), await requireActionUser());
    if (isRefused(done)) return done;
    return finish(done, done.state === "works" ? "Zernio accepted the key." : `Zernio refused the key${done.detail ? `: ${done.detail}` : "."}`);
  } catch (err) {
    return actionError(err, "Zernio could not be asked. Try again.");
  }
}

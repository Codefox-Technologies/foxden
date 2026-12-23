"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { APP_SLOTS, clearApp, setApp } from "@/lib/social/clients";
import { checkSlot } from "@/lib/social/app-checks";

type SlotName = keyof typeof APP_SLOTS;
const slotOf = (form: FormData): SlotName | null => {
  const raw = String(form.get("slot") ?? "");
  return raw in APP_SLOTS ? (raw as SlotName) : null;
};

/** A person's act: it hands over a secret, which no tool carries. */
export async function saveSocialClientAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const slot = slotOf(form);
    if (!slot) return { error: "Choose which app this is." };
    // The posting service has its own form and rules (`chooseServiceAction`).
    if (slot === "service") return { error: "Choose the posting service on its own card." };
    const config = slot === "meta" ? { configId: String(form.get("config_id") ?? "").trim() } : undefined;
    const done = await setApp(getDb(), await requireActionUser(), APP_SLOTS[slot], { clientId: form.get("client_id"), secret: form.get("secret"), config });
    if (isRefused(done)) return done;
    revalidatePath("/settings/connections");
    return { notice: "Saved. The secret is kept sealed and never shown again: press Check to try it." };
  } catch (err) {
    return actionError(err, "The app could not be saved. Try again.");
  }
}

export async function checkSocialClientAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const slot = slotOf(form);
    if (!slot) return { error: "Choose which app this is." };
    const done = await checkSlot(getDb(), await requireActionUser(), slot);
    if (isRefused(done)) return done;
    revalidatePath("/settings/connections");
    return done.state === "works" ? { notice: "It works." } : { error: done.detail ?? "The network refused it." };
  } catch (err) {
    return actionError(err, "The app could not be checked. Try again.");
  }
}

/**
 * A person's act, since it hands over a key no tool carries. Choosing another service stops the old one's
 * accounts, once the person ticked so.
 */
export async function chooseServiceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const { chooseService } = await import("@/lib/social/service-accounts");
    const done = await chooseService(getDb(), await requireActionUser(), { service: form.get("service"), key: form.get("secret"), stopOld: form.get("stop_old") === "on" });
    if (isRefused(done)) return done;
    revalidatePath("/settings/connections");
    revalidatePath("/social/accounts");
    return { notice: "Saved. The key is kept sealed and never shown again: press Check to try it." };
  } catch (err) {
    return actionError(err, "The posting service could not be saved. Try again.");
  }
}

/** The posting service's accounts stop, each saying why. */
export async function clearSocialClientAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const slot = slotOf(form);
    if (!slot) return { error: "Choose which app this is." };
    if (slot === "service") {
      const { removeService } = await import("@/lib/social/service-accounts");
      const gone = await removeService(getDb(), await requireActionUser(), { stopOld: form.get("stop_old") === "on" });
      if (isRefused(gone)) return gone;
      revalidatePath("/settings/connections");
      return { notice: "Removed. Accounts added through it do not post until a service is chosen again." };
    }
    const done = await clearApp(getDb(), await requireActionUser(), APP_SLOTS[slot]);
    if (isRefused(done)) return done;
    revalidatePath("/settings/connections");
    return { notice: "Removed." };
  } catch (err) {
    return actionError(err, "The app could not be removed. Try again.");
  }
}

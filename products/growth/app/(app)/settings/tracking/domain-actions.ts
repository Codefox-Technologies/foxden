"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { addPageDomain, checkPageDomain, removePageDomain, setFrontDoor } from "@/lib/pages/domains";
import { DOMAIN_STATE_COPY } from "@/lib/pages/words";

const refresh = () => {
  revalidatePath("/settings/tracking");
  revalidatePath("/pages", "layout");
};

export async function addPageDomainAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await addPageDomain(getDb(), await requireActionUser(), form.get("host"), undefined, form.get("serves") ?? "pages");
    if (isRefused(done)) return done;
    refresh();
    return { notice: `${done.host} added and checked: ${DOMAIN_STATE_COPY[done.state].label.toLowerCase()}.` };
  } catch (err) {
    return actionError(err, "The address could not be added. Try again.");
  }
}

export async function checkPageDomainAction(id: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  try {
    const done = await checkPageDomain(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh();
    return { notice: `${done.host} checked: ${DOMAIN_STATE_COPY[done.state].label.toLowerCase()}.` };
  } catch (err) {
    return actionError(err, "The address could not be checked. Try again.");
  }
}

export async function removePageDomainAction(id: string): Promise<{ error?: string }> {
  try {
    const done = await removePageDomain(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh();
    return {};
  } catch (err) {
    return actionError(err, "The address could not be removed. Try again.");
  }
}

export async function setFrontDoorAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await setFrontDoor(getDb(), await requireActionUser(), id, form.get("linkId"));
    if (isRefused(done)) return done;
    refresh();
    return { notice: done.frontDoorLinkId ? `${done.host} has its front door.` : `${done.host} has no front door.` };
  } catch (err) {
    return actionError(err, "The front door could not be saved. Try again.");
  }
}

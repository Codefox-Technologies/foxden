"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { addSuppression, removeSuppression } from "@/lib/audience/suppressions";
import { REASON_COPY } from "@/lib/audience/words";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";

export type SuppressState = ActionState;

export async function addSuppressionAction(_prev: SuppressState, form: FormData): Promise<SuppressState> {
  try {
    const done = await addSuppression(getDb(), await requireActionUser(), { email: String(form.get("email") ?? ""), note: String(form.get("note") ?? "") });
    if (isRefused(done)) return done;
    revalidatePath("/do-not-mail");
    revalidatePath("/contacts");
    return { notice: done.added ? `${done.email} will not be mailed.` : `${done.email} is on the list already (${REASON_COPY[done.reason].toLowerCase()}).` };
  } catch (err) {
    return actionError(err, "The address could not be added. Try again.");
  }
}

export async function removeSuppressionAction(email: string): Promise<ActionState> {
  try {
    const done = await removeSuppression(getDb(), await requireActionUser(), email, "screen");
    if (isRefused(done)) return done;
    revalidatePath("/do-not-mail");
    revalidatePath("/contacts");
    return { notice: done.held ?? `${done.email} may be mailed again` };
  } catch (err) {
    return actionError(err, "The address could not be taken off. Try again.");
  }
}

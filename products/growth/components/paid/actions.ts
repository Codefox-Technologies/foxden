"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { recordAdsNo, recordAdsYes } from "@/lib/paid/permission";

/** A person's, on this screen only: a tool cannot agree for anyone. */
export async function recordAdsYesAction(contactId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await recordAdsYes(getDb(), await requireActionUser(), { contactId, note: form.get("note") }, "screen");
    if (isRefused(done)) return done;
    revalidatePath(`/contacts/${contactId}`);
    return { ok: true, notice: done.recorded ? "Recorded: they said yes to ads." : "They had already said yes." };
  } catch (err) {
    return actionError(err, "The yes could not be recorded. Try again.");
  }
}

export async function recordAdsNoAction(contactId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await recordAdsNo(getDb(), await requireActionUser(), { contactId, note: form.get("note") }, "screen");
    if (isRefused(done)) return done;
    revalidatePath(`/contacts/${contactId}`);
    return { ok: true, notice: done.recorded ? "Recorded: they said no to ads." : "They had already said no." };
  } catch (err) {
    return actionError(err, "The no could not be recorded. Try again.");
  }
}

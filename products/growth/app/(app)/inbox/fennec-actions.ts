"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { fennecContactChoices, makeLeadFromItem, noteItemOnContact } from "@/lib/listening/fennec";
import { FENNEC_COPY } from "@/lib/listening/fennec-words";
import { addReason } from "@/lib/outbound/reasons";
import { REASON_COPY } from "@/lib/outbound/words";

type Made = ActionState<{ url?: string }>;

export async function makeLeadAction(id: string, input: { name: string; company: string; email: string }): Promise<Made> {
  try {
    const done = await makeLeadFromItem(getDb(), await requireActionUser(), id, input);
    if (isRefused(done)) return done;
    revalidatePath("/inbox");
    return { ok: true, notice: done.created ? FENNEC_COPY.leadMade : done.joined ? FENNEC_COPY.leadJoined : FENNEC_COPY.leadAgain, url: done.url };
  } catch (err) {
    return actionError(err, "The lead could not be made. Try again.");
  }
}

export async function noteOnContactAction(id: string, contactId: string, note: string): Promise<Made> {
  try {
    const done = await noteItemOnContact(getDb(), await requireActionUser(), id, contactId, note);
    if (isRefused(done)) return done;
    revalidatePath("/inbox");
    return { ok: true, notice: done.created ? FENNEC_COPY.noted(done.name) : FENNEC_COPY.notedAgain(done.name), url: done.url };
  } catch (err) {
    return actionError(err, "The note could not be added. Try again.");
  }
}

export async function reasonFromItemAction(id: string, contactId: string, words: string): Promise<Made> {
  try {
    const done = await addReason(getDb(), await requireActionUser(), { contactId, kind: "signal", words, sourceRef: id }, { source: "listening" });
    if (isRefused(done)) return done;
    revalidatePath("/inbox");
    return { ok: true, notice: REASON_COPY.fromItemKept };
  } catch (err) {
    return actionError(err, "The reason could not be kept. Try again.");
  }
}

export async function searchFennecContactsAction(q: string): Promise<Array<{ value: string; label: string; detail?: string }>> {
  await requireActionUser();
  return fennecContactChoices(getDb(), typeof q === "string" ? q.slice(0, 200) : "");
}

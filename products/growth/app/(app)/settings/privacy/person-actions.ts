"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { ERASE_COPY, PERSON_COPY } from "@/lib/compliance/people/copy";
import { erasePerson } from "@/lib/compliance/people/erase";
import { sendBackEraseAsk } from "@/lib/compliance/people/erase-asks";
import { mayReadPeople } from "@/lib/compliance/people/export";
import { readStops, stopPerson, stopsWords } from "@/lib/compliance/people/stops";
import { readSubjectInput, readSubjectRef, subjectRef } from "@/lib/compliance/people/subject";
import { getDb } from "@/lib/db/client";

/**
 * The form posts the address and the page opens by a sealed reference, so the address is never in an address
 * bar, a link or a log.
 */
export async function findPersonAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await requireActionUser();
  if (!mayReadPeople(by)) return { error: PERSON_COPY.refuse };
  const input = readSubjectInput(form.get("email"), form.get("handles"));
  if ("error" in input) return input;
  redirect(`/settings/privacy/${subjectRef(input)}`);
}

/** Bound to the record drawn; it also releases an assistant's ask about the same person. */
export async function erasePersonAction(ref: string, fingerprint: string, received: string): Promise<ActionState> {
  const input = readSubjectRef(ref);
  if (!input) return { error: PERSON_COPY.expired };
  let done;
  try {
    done = await erasePerson(getDb(), await requireActionUser(), input, { fingerprint, received });
  } catch (err) {
    return actionError(err, "Nothing was erased. Try again.");
  }
  if ("error" in done) return done;
  revalidatePath("/settings/privacy", "layout");
  redirect(`/settings/privacy?erased=${done.erased}&left=${done.left.length}`);
}

/** Never held. */
export async function stopPersonAction(ref: string, keys: string[] | "all", received: string): Promise<ActionState> {
  const input = readSubjectRef(ref);
  if (!input) return { error: PERSON_COPY.expired };
  const stops = keys === "all" ? "all" : readStops(keys);
  if (stops !== "all" && "error" in stops) return stops;
  try {
    const done = await stopPerson(getDb(), await requireActionUser(), input, stops, { via: "screen", received });
    if ("error" in done) return done;
    revalidatePath("/settings/privacy", "layout");
    return { notice: ERASE_COPY.stopped(stopsWords(done.stopped)) };
  } catch (err) {
    return actionError(err, "Nothing was stopped. Try again.");
  }
}

export async function sendBackEraseAction(askId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendBackEraseAsk(getDb(), await requireActionUser(), askId, form.get("reason"));
    if ("error" in done) return done;
    revalidatePath("/settings/privacy", "layout");
    return { notice: ERASE_COPY.sentBack };
  } catch (err) {
    return actionError(err, "That could not be sent back. Try again.");
  }
}

"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { forgetAuthor } from "@/lib/listening/forget";
import { addInboxNote, assignItem, moveToInbox, recordManualAnswer, setItemStatus, setMentionMood } from "@/lib/listening/inbox";
import { INBOX_COPY } from "@/lib/listening/inbox-words";
import { readItemAgain, setOwnChannelReading } from "@/lib/listening/own";
import { OWN_WORDS } from "@/lib/listening/own/words";

const touched = () => {
  revalidatePath("/inbox");
  revalidatePath("/listening");
};

/** `to` is a person's id, or null for nobody. */
export async function assignInboxItemAction(id: string, to: string | null): Promise<ActionState> {
  try {
    const done = await assignItem(getDb(), await requireActionUser(), id, to);
    if (isRefused(done)) return done;
    touched();
    return { ok: true, notice: done.assignee ? INBOX_COPY.assigned(done.assignee.name) : INBOX_COPY.unassigned };
  } catch (err) {
    return actionError(err, "It could not be given to them. Try again.");
  }
}

export async function setInboxStatusAction(id: string, status: "open" | "done" | "dismissed"): Promise<ActionState> {
  try {
    const done = await setItemStatus(getDb(), await requireActionUser(), id, status);
    if (isRefused(done)) return done;
    touched();
    return { ok: true, notice: status === "done" ? INBOX_COPY.markedDone : status === "dismissed" ? INBOX_COPY.dismissedDone : INBOX_COPY.openedAgain };
  } catch (err) {
    return actionError(err, "Its state could not be changed. Try again.");
  }
}

export async function moveToInboxAction(id: string): Promise<ActionState> {
  try {
    const done = await moveToInbox(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    touched();
    return { ok: true, notice: INBOX_COPY.movedIn };
  } catch (err) {
    return actionError(err, "It could not be moved to the inbox. Try again.");
  }
}

export async function addInboxNoteAction(id: string, body: string): Promise<ActionState> {
  try {
    const done = await addInboxNote(getDb(), await requireActionUser(), id, body);
    if (isRefused(done)) return done;
    touched();
    return { ok: true, notice: INBOX_COPY.noteSaved };
  } catch (err) {
    return actionError(err, "The note could not be saved. Try again.");
  }
}

export async function setMentionMoodAction(id: string, mood: string): Promise<ActionState> {
  try {
    const done = await setMentionMood(getDb(), await requireActionUser(), id, mood);
    if (isRefused(done)) return done;
    touched();
    return { ok: true, notice: done.movedIn ? `${INBOX_COPY.moodSaved} ${INBOX_COPY.movedIn}` : INBOX_COPY.moodSaved };
  } catch (err) {
    return actionError(err, "The mood could not be saved. Try again.");
  }
}

export async function forgetAuthorAction(id: string): Promise<ActionState> {
  try {
    const done = await forgetAuthor(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    touched();
    revalidatePath("/settings/listening");
    return { ok: true, notice: INBOX_COPY.forgotten };
  } catch (err) {
    return actionError(err, "They could not be forgotten. Try again.");
  }
}

export async function setOwnChannelReadingAction(accountId: string, on: boolean): Promise<ActionState> {
  try {
    const done = await setOwnChannelReading(getDb(), await requireActionUser(), accountId, on);
    if (isRefused(done)) return done;
    revalidatePath("/listening");
    revalidatePath("/social/accounts");
    return { ok: true, notice: on ? OWN_WORDS.on : OWN_WORDS.off };
  } catch (err) {
    return actionError(err, "The switch could not be saved. Try again.");
  }
}

export async function readItemAgainAction(id: string): Promise<ActionState> {
  try {
    const done = await readItemAgain(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    touched();
    return { ok: true, notice: OWN_WORDS.readAgainDone };
  } catch (err) {
    return actionError(err, "It could not be read again. Try again.");
  }
}

export async function recordManualAnswerAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await recordManualAnswer(getDb(), await requireActionUser(), id, form.get("proof"));
    if (isRefused(done)) return done;
    touched();
    return { ok: true, notice: "Reply recorded and item marked done." };
  } catch (err) {
    return actionError(err, "The reply could not be recorded. Try again.");
  }
}

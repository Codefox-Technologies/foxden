"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { markAnswered, replyToQuestion } from "@/lib/rooms/visits/questions";

/** Answering a visitor's question in the room (rooms redesign §7): the reply goes to them alone; lib/rooms decides who may. */
export async function replyAction(roomId: string, questionId: string, asker: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await replyToQuestion(getDb(), viewerOf(await requireActionUser()), questionId, String(form.get("reply") ?? ""));
    revalidatePath(`/rooms/${roomId}`, "layout");
    return { ok: true, notice: done.mailed ? `Sent to ${asker}, and shown to them beside the item.` : `Saved, and shown to ${asker} beside the item. Email isn't set up here, so tell them it is there.` };
  } catch (err) {
    return actionError(err, "Could not send the answer.");
  }
}

export async function markAnsweredAction(roomId: string, questionId: string, answered: boolean): Promise<ActionState> {
  try {
    await markAnswered(getDb(), viewerOf(await requireActionUser()), questionId, answered);
    revalidatePath(`/rooms/${roomId}`, "layout");
    return { ok: true, notice: answered ? "Marked answered. Nothing was sent." : "Marked as waiting again." };
  } catch (err) {
    return actionError(err, "Could not change it.");
  }
}

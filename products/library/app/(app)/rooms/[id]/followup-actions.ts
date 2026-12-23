"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { SKIP_WORDS } from "@/lib/brain/followup/draft";
import { discardFollowup, markFollowupSent, requestFollowup, sendFollowupAnswer } from "@/lib/brain/followup/outcome";
import { OFF_WORDS } from "@/lib/brain/settings";
import { getDb } from "@/lib/db/client";

/**
 * lib/brain/followup decides who may: anyone who sees the room asks for a draft, only its managers send or
 * discard one. Library sends nothing itself: a follow-up goes from the person's own mail.
 */

export async function sendDraftAnswerAction(roomId: string, followupId: string, asker: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendFollowupAnswer(getDb(), viewerOf(await requireActionUser()), followupId, String(form.get("reply") ?? ""));
    revalidatePath(`/rooms/${roomId}`, "layout");
    return { ok: true, notice: done.mailed ? `Sent to ${asker}, and shown to them beside the item.` : `Saved, and shown to ${asker} beside the item. Email isn't set up here, so tell them it is there.` };
  } catch (err) {
    return actionError(err, "Could not send the answer.");
  }
}

export async function markFollowupSentAction(roomId: string, followupId: string, text: string): Promise<ActionState> {
  try {
    await markFollowupSent(getDb(), viewerOf(await requireActionUser()), followupId, text);
    revalidatePath(`/rooms/${roomId}`, "layout");
    return { ok: true, notice: "Marked sent, and the questions it answers are marked answered." };
  } catch (err) {
    return actionError(err, "Could not mark it sent.");
  }
}

export async function discardFollowupAction(roomId: string, followupId: string): Promise<ActionState> {
  try {
    await discardFollowup(getDb(), viewerOf(await requireActionUser()), followupId);
    revalidatePath(`/rooms/${roomId}`, "layout");
    return { ok: true, notice: "Draft discarded. Nothing was sent." };
  } catch (err) {
    return actionError(err, "Could not discard it.");
  }
}

export async function requestFollowupAction(roomId: string, target: { questionId?: string; inviteeId?: string }): Promise<ActionState> {
  try {
    const out = await requestFollowup(getDb(), viewerOf(await requireActionUser()), { roomId, ...target, slot: randomUUID() });
    revalidatePath(`/rooms/${roomId}`, "layout");
    if (out.status === "drafted") return { ok: true, notice: "Drafted. Check it, change what you like, then send it yourself." };
    if (out.status === "waiting") return { ok: true, notice: "A draft already waits for this: it is below." };
    if (out.status === "skipped") return { error: out.why in OFF_WORDS ? OFF_WORDS[out.why as keyof typeof OFF_WORDS] : SKIP_WORDS[out.why as keyof typeof SKIP_WORDS] };
    return { error: out.reason === "limited" ? "The AI limit for Documents is used up for now. Try again later." : "The draft could not be finished. Try again in a minute." };
  } catch (err) {
    return actionError(err, "Could not draft it.");
  }
}

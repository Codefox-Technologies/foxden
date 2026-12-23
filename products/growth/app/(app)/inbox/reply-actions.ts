"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { deleteReply, draftReply, releaseReply, resolveReply, sendBackReply, sendReply, takeBackReply } from "@/lib/listening/replies";
import { REPLY_COPY } from "@/lib/listening/reply-words";

/** Release and Send back are a person's only, on the item. */

const touched = () => {
  revalidatePath("/inbox");
  revalidatePath("/");
};

/**
 * It goes now when they may answer as the company, else it waits for a person who may. Refused, nothing is
 * kept.
 */
export async function replyToItemAction(itemId: string, input: { text: string; accountId?: string | null }): Promise<ActionState & { asked?: boolean }> {
  try {
    const db = getDb();
    const by = await requireActionUser();
    const draft = await draftReply(db, by, itemId, { text: input.text, accountId: input.accountId ?? undefined }, "screen");
    if (isRefused(draft)) return draft;
    const sent = await sendReply(db, by, draft.id, { via: "screen" });
    if (isRefused(sent)) {
      await deleteReply(db, by, draft.id);
      return sent;
    }
    touched();
    return { ok: true, notice: sent.asked ? REPLY_COPY.askedToast : REPLY_COPY.sentToast, asked: sent.asked };
  } catch (err) {
    return actionError(err, "The answer could not be sent. Try again.");
  }
}

export async function sendDraftReplyAction(replyId: string, version: number): Promise<ActionState> {
  try {
    const done = await sendReply(getDb(), await requireActionUser(), replyId, { version, via: "screen" });
    if (isRefused(done)) return done;
    touched();
    return { ok: true, notice: done.asked ? REPLY_COPY.askedToast : REPLY_COPY.sentToast };
  } catch (err) {
    return actionError(err, "The answer could not be sent. Try again.");
  }
}

/** A person's only, never a tool's. */
export async function releaseReplyAction(replyId: string, input: { version?: number }): Promise<ActionState> {
  try {
    const done = await releaseReply(getDb(), await requireActionUser(), replyId, { version: input.version });
    if (isRefused(done)) return done;
    touched();
    return { ok: true, notice: REPLY_COPY.released };
  } catch (err) {
    return actionError(err, "The answer could not be released. Try again.");
  }
}

/** A person's only, never a tool's. */
export async function sendBackReplyAction(replyId: string, input: { version?: number; reason?: string }): Promise<ActionState> {
  try {
    const done = await sendBackReply(getDb(), await requireActionUser(), replyId, { version: input.version, reason: input.reason });
    if (isRefused(done)) return done;
    touched();
    return { ok: true, notice: "Sent back, with your reason." };
  } catch (err) {
    return actionError(err, "The answer could not be sent back. Try again.");
  }
}

export async function takeBackReplyAction(replyId: string): Promise<ActionState> {
  try {
    const done = await takeBackReply(getDb(), await requireActionUser(), replyId);
    if (isRefused(done)) return done;
    touched();
    return { ok: true, notice: "Taken back: it is a draft again." };
  } catch (err) {
    return actionError(err, "It could not be taken back. Try again.");
  }
}

export async function deleteReplyAction(replyId: string): Promise<ActionState> {
  try {
    const done = await deleteReply(getDb(), await requireActionUser(), replyId);
    if (isRefused(done)) return done;
    touched();
    return { ok: true, notice: "Deleted." };
  } catch (err) {
    return actionError(err, "The draft could not be deleted. Try again.");
  }
}

export async function resolveReplyAction(replyId: string, outcome: "sent" | "not_sent"): Promise<ActionState> {
  try {
    const done = await resolveReply(getDb(), await requireActionUser(), replyId, { outcome });
    if (isRefused(done)) return done;
    touched();
    return { ok: true, notice: outcome === "sent" ? "Noted: it is there." : "Noted: it did not go." };
  } catch (err) {
    return actionError(err, "That could not be noted. Try again.");
  }
}

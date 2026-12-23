"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { IDEA_COPY, SUGGEST_COPY, SUGGEST_REFUSE } from "@/lib/listening/idea-words";
import { markQuote, saveIdea } from "@/lib/listening/ideas";
import { getReply, sendReply, updateReply } from "@/lib/listening/replies";
import { REPLY_COPY } from "@/lib/listening/reply-words";
import { suggestReply } from "@/lib/listening/suggest";

const touched = () => {
  revalidatePath("/inbox");
  revalidatePath("/studio");
};

/** A person's mark, never a tool's: it is their judgement that the author may be quoted. */
export async function markQuoteAction(itemId: string, on: boolean): Promise<ActionState> {
  try {
    const done = await markQuote(getDb(), await requireActionUser(), itemId, on === true);
    if (isRefused(done)) return done;
    touched();
    return { ok: true, notice: done.quote ? IDEA_COPY.quoted : IDEA_COPY.unquoted };
  } catch (err) {
    return actionError(err, "The mention could not be marked. Try again.");
  }
}

export async function saveIdeaAction(itemId: string, input: { note?: string; clear?: boolean }): Promise<ActionState> {
  try {
    const done = await saveIdea(getDb(), await requireActionUser(), itemId, { note: input.note, clear: input.clear === true });
    if (isRefused(done)) return done;
    touched();
    return { ok: true, notice: input.clear ? IDEA_COPY.cleared : IDEA_COPY.saved };
  } catch (err) {
    return actionError(err, "The idea could not be saved. Try again.");
  }
}

/**
 * The press's own id (`requestId`) makes a second press of the same ask find the first's suggestion. Nothing
 * is sent.
 */
export async function suggestReplyAction(itemId: string, input: { accountId?: string; requestId?: string }): Promise<ActionState> {
  try {
    const done = await suggestReply(getDb(), await requireActionUser(), itemId, { accountId: input.accountId, requestId: input.requestId }, "screen");
    if ("error" in done) return { error: done.error };
    touched();
    return { ok: true, notice: SUGGEST_COPY.done };
  } catch (err) {
    return actionError(err, "No suggestion came back. Try again, or write it yourself.");
  }
}

/**
 * It goes now when they may answer as the company, else it waits for a person who may. Refused, the suggestion
 * stays, with their changes.
 */
export async function sendSuggestedReplyAction(replyId: string, input: { text: string; accountId?: string }): Promise<ActionState & { asked?: boolean }> {
  try {
    const db = getDb();
    const by = await requireActionUser();
    const r = await getReply(db, replyId);
    if (!r || r.createdBy?.id !== by.id || !r.suggestedByAi || r.state !== "draft") return { error: SUGGEST_REFUSE.notSuggested };
    const changed = await updateReply(db, by, replyId, { text: input.text, ...(input.accountId ? { accountId: input.accountId } : {}) });
    if (isRefused(changed)) return changed;
    // The version this press just wrote: anything that changed it since (an assistant's update_reply) is refused.
    const sent = await sendReply(db, by, replyId, { via: "screen", version: changed.version });
    if (isRefused(sent)) return sent;
    touched();
    revalidatePath("/");
    return { ok: true, notice: sent.asked ? REPLY_COPY.askedToast : REPLY_COPY.sentToast, asked: sent.asked };
  } catch (err) {
    return actionError(err, "The answer could not be sent. Try again.");
  }
}

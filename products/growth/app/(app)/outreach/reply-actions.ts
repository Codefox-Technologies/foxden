"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import type { OutreachReplyLabel } from "@/lib/db/schema";
import { labelReply, leaveAlone, releaseReply, sendBackReply, sendOutreachReply, setReplyStatus } from "@/lib/outbound/replies";
import { REPLY_WORDS } from "@/lib/outbound/words";
import { suggestOutreachReply } from "@/lib/outbound/ai/reply";

/**
 * An answer goes at once from the mailbox's owner or a manager; anyone else's asks. Letting a waiting answer go
 * or sending it back is the owner's or a manager's, against the print drawn.
 */

const id = (form: FormData) => String(form.get("reply_id") ?? "");
const done = (notice: string): ActionState => {
  revalidatePath("/inbox");
  return { notice };
};

export async function sendReplyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const out = await sendOutreachReply(getDb(), await requireActionUser(), id(form), { text: String(form.get("text") ?? "") }, "screen");
    if ("error" in out) return out;
    return done("waiting" in out ? REPLY_WORDS.asked : "Sent, in their thread.");
  } catch (err) {
    return actionError(err, "The answer could not be sent. Try again.");
  }
}

export async function suggestReplyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const out = await suggestOutreachReply(getDb(), await requireActionUser(), id(form), "screen");
    if ("error" in out) return out;
    return done("A reply is in the box. Read it and change what you like: nothing goes until you send it.");
  } catch (err) {
    return actionError(err, "No reply came back. Try again, or write it yourself.");
  }
}

export async function releaseReplyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const out = await releaseReply(getDb(), await requireActionUser(), id(form), form.get("print"));
    if ("error" in out) return out;
    return done("Sent, exactly as you read it.");
  } catch (err) {
    return actionError(err, "The answer could not be sent. Try again.");
  }
}

export async function sendBackReplyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const out = await sendBackReply(getDb(), await requireActionUser(), id(form), (form.get("note") as string) || null);
    if ("error" in out) return out;
    return done("Sent back to whoever asked, with your note.");
  } catch (err) {
    return actionError(err, "It could not be sent back. Try again.");
  }
}

export async function labelReplyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const out = await labelReply(getDb(), await requireActionUser(), id(form), String(form.get("label") ?? "") as OutreachReplyLabel);
    if ("error" in out) return out;
    return done("Labelled.");
  } catch (err) {
    return actionError(err, "The label could not be set. Try again.");
  }
}

export async function leaveAloneAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const out = await leaveAlone(getDb(), await requireActionUser(), { messageId: id(form) });
    if ("error" in out) return out;
    return done("All email to them has stopped, newsletters included: they are on the do-not-mail list.");
  } catch (err) {
    return actionError(err, "They could not be left alone. Try again.");
  }
}

export async function replyStatusAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const out = await setReplyStatus(getDb(), await requireActionUser(), id(form), form.get("status") === "open" ? "open" : "done");
    if ("error" in out) return out;
    return done(out.status === "done" ? "Marked done." : "Open again.");
  } catch (err) {
    return actionError(err, "It could not be changed. Try again.");
  }
}

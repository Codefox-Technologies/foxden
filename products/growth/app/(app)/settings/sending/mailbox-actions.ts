"use server";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { checkMailbox, removeMailbox, setMailbox } from "@/lib/delivery/mailbox/mailbox";
import { queueMailboxRead } from "@/lib/delivery/mailbox/read";

/**
 * Setting the mailbox up or changing it is this screen's alone: it carries a password, which no tool may
 * carry.
 */

const refresh = () => {
};

export async function setMailboxAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await setMailbox(getDb(), await requireActionUser(), {
      address: form.get("address"),
      host: form.get("host"),
      port: form.get("port"),
      security: form.get("security"),
      username: form.get("username"),
      password: form.get("password"),
      folder: form.get("folder"),
      afterRead: form.get("afterRead"),
      moveTo: form.get("moveTo"),
      practice: form.get("practice"),
    });
    if (isRefused(done)) return done;
    refresh();
    return { notice: done.words };
  } catch (err) {
    return actionError(err, "The bounce mailbox could not be saved. Try again.");
  }
}

export async function checkMailboxAction(): Promise<ActionState> {
  try {
    const done = await checkMailbox(getDb(), await requireActionUser());
    if (isRefused(done)) return done;
    refresh();
    return done.ok ? { notice: done.words } : { error: done.words };
  } catch (err) {
    return actionError(err, "The bounce mailbox could not be checked. Try again.");
  }
}

export async function readMailboxAction(): Promise<ActionState> {
  try {
    const done = await queueMailboxRead(getDb(), await requireActionUser());
    if (isRefused(done)) return done;
    refresh();
    return { notice: "A read is queued: what it finds shows here within a minute." };
  } catch (err) {
    return actionError(err, "The read could not be queued. Try again.");
  }
}

export async function removeMailboxAction(): Promise<ActionState> {
  try {
    const done = await removeMailbox(getDb(), await requireActionUser());
    if (isRefused(done)) return done;
    refresh();
    return { notice: done.services.length ? `Removed. ${done.services.join(", ")} now report nothing until you choose again.` : "Removed." };
  } catch (err) {
    return actionError(err, "The bounce mailbox could not be removed. Try again.");
  }
}

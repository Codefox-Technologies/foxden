"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { changeSmtpMailboxConnection, pauseMailbox, removeMailbox, resumeMailbox, setMailboxLimits } from "@/lib/outbound/mailboxes";

/** Pause is anyone's, never held; Resume is a person's who can manage. */

const refresh = (id: string) => {
  revalidatePath("/settings/outreach");
  revalidatePath(`/settings/outreach/mailboxes/${id}`);
};

export async function setMailboxLimitsAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const ceiling = form.get("ceiling");
    const done = await setMailboxLimits(
      getDb(),
      await requireActionUser(),
      id,
      { signature: form.get("signature"), ceiling: ceiling === null ? undefined : ceiling === "" ? null : ceiling },
      "screen",
    );
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: "Saved." };
  } catch (err) {
    return actionError(err, "The mailbox could not be changed. Try again.");
  }
}

/**
 * A blank password keeps the sealed one only while the servers and sign-in stay the same. Proved like
 * connecting.
 */
export async function changeConnectionAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await changeSmtpMailboxConnection(
      getDb(),
      await requireActionUser(),
      id,
      {
        smtpHost: form.get("smtp_host"),
        smtpPort: form.get("smtp_port"),
        imapHost: form.get("imap_host"),
        imapPort: form.get("imap_port"),
        security: form.get("security"),
        user: form.get("user"),
        password: form.get("password"),
      },
      "screen",
    );
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: "The connection is changed and proved." };
  } catch (err) {
    return actionError(err, "The connection could not be changed. Try again.");
  }
}

export async function pauseMailboxAction(id: string): Promise<ActionState> {
  try {
    const done = await pauseMailbox(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: `${done.address} paused. It sends and reads nothing until a person who can manage resumes it.` };
  } catch (err) {
    return actionError(err, "The mailbox could not be paused. Try again.");
  }
}

export async function resumeMailboxAction(id: string): Promise<ActionState> {
  try {
    const done = await resumeMailbox(getDb(), await requireActionUser(), id, "screen");
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: `${done.address} resumed.` };
  } catch (err) {
    return actionError(err, "The mailbox could not be resumed. Try again.");
  }
}

export async function removeMailboxAction(id: string): Promise<ActionState> {
  try {
    const done = await removeMailbox(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    revalidatePath("/settings/outreach");
    return { notice: done.words };
  } catch (err) {
    return actionError(err, "The mailbox could not be removed. Try again.");
  }
}

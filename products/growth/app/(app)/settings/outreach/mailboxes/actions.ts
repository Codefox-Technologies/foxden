"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { connectSmtpMailbox } from "@/lib/outbound/mailboxes";

/**
 * The screen's alone: a password never rides a tool (the parity map's `human` exemption). The connection is
 * proved before anything is kept.
 */

export async function connectMailboxAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string | undefined;
  try {
    const done = await connectSmtpMailbox(
      getDb(),
      await requireActionUser(),
      {
        address: form.get("address"),
        ownerId: form.get("owner_id"),
        signature: form.get("signature"),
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
    id = done.id;
    revalidatePath("/settings/outreach");
  } catch (err) {
    return actionError(err, "The mailbox could not be connected. Try again.");
  }
  redirect(`/settings/outreach/mailboxes/${id}`);
}

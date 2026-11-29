"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { inviteMany, removeUnopenedJoiners, sendInvitations } from "@/lib/rooms/invitees";
import { copyLink } from "@/lib/rooms/links";
import { setWelcomeNote } from "@/lib/rooms/rooms";

/**
 * The room's Share dialog and People (rooms redesign §1, §6, and the Share dialog): people added at once
 * and sent their invitations or handed their links, each one's link copied or previewed, and the room link. Each asks for its person itself; lib/rooms decides what they may do, and the
 * links are opened only there.
 */

const refresh = (roomId: string) => {
  revalidatePath("/rooms");
  revalidatePath(`/rooms/${roomId}`, "layout");
};

/**
 * The Share dialog's two buttons (rooms redesign): the people typed or pasted, added at once with a link
 * each, then either sent their invitations (after the dialog has named every one of them, G6) or handed back
 * their links to copy, with nothing sent.
 */
export type ShareAnswer =
  | { ok: true; added: Array<{ id: string; name: string; email: string }>; links: Array<{ id: string; link: string }>; notice: string }
  | { ok?: false; error: string };

export async function shareAction(roomId: string, raw: string, contacts: Record<string, string>, how: "send" | "copy", message?: string): Promise<ShareAnswer> {
  try {
    const viewer = viewerOf(await requireActionUser());
    const db = getDb();
    // The message, changed in the dialog, is saved with the room first, so what goes out says it.
    if (message !== undefined) await setWelcomeNote(db, viewer, roomId, message);
    const { added } = await inviteMany(db, viewer, roomId, raw, contacts);
    refresh(roomId);
    const who = added.length === 1 ? added[0]!.name : `${added.length} people`;
    if (how === "send") {
      try {
        const done = await sendInvitations(db, viewer, roomId, added.map((a) => a.id));
        const skipped = done.skipped.length ? ` Not sent to ${done.skipped.join(", ")}.` : "";
        return { ok: true, added, links: [], notice: `${done.sent.length === 1 ? `${done.sent[0]}'s invitation is on its way` : `${done.sent.length} invitations are on their way`}.${skipped}` };
      } catch (err) {
        // They are in the room either way: say so, and that nothing went.
        const why = actionError(err, "The invitations were not sent.").error;
        return { ok: true, added, links: [], notice: `${who} ${added.length === 1 ? "is" : "are"} added, but nothing was sent: ${why}` };
      }
    }
    const links: Array<{ id: string; link: string }> = [];
    for (const a of added) {
      const got = await copyLink(db, viewer, a.id);
      if (got.ok) links.push({ id: a.id, link: got.link });
    }
    return { ok: true, added, links, notice: `${who} ${added.length === 1 ? "is" : "are"} added. Nothing was sent.` };
  } catch (err) {
    return actionError(err, "Could not add them.") as { error: string };
  }
}

/** The message people get (the room's welcome note, 0044): their invitation's first words and the card they arrive at. */
export async function saveMessageAction(roomId: string, message: string): Promise<ActionState> {
  try {
    await setWelcomeNote(getDb(), viewerOf(await requireActionUser()), roomId, message);
    refresh(roomId);
    return { ok: true, notice: "Saved. It is what people you invite read first, and the card they arrive at." };
  } catch (err) {
    return actionError(err, "Could not save the message.");
  }
}

export type LinkAnswer = { ok: true; link: string } | { ok?: false; error: string; madeBefore?: boolean };

/** One person's link, copied again (managers only, audited); a link made before Vulpes saved links says so. */
export async function copyLinkAction(roomId: string, inviteeId: string): Promise<LinkAnswer> {
  try {
    const viewer = viewerOf(await requireActionUser());
    const got = await copyLink(getDb(), viewer, inviteeId);
    refresh(roomId);
    return got.ok ? { ok: true, link: got.link } : { error: got.message, madeBefore: true };
  } catch (err) {
    return actionError(err, "Could not copy the link.") as { error: string };
  }
}

/** Clears what a passed-around link left behind: everyone who gave a name at the room's link and never got past the join (lib/rooms/invitees.ts `removeUnopenedJoiners`, which asks who may). */
export async function removeUnopenedAction(roomId: string): Promise<ActionState<{ removed?: number }>> {
  try {
    const removed = await removeUnopenedJoiners(getDb(), viewerOf(await requireActionUser()), roomId);
    refresh(roomId);
    return { ok: true, removed, notice: removed === 0 ? "Nobody to remove: everyone who came by the link has opened the room." : removed === 1 ? "1 person who never came in is removed." : `${removed} people who never came in are removed.` };
  } catch (err) {
    return actionError(err, "Nobody was removed.");
  }
}

export async function sendInvitationsAction(roomId: string, inviteeIds: string[]): Promise<ActionState<{ sent?: string[]; skipped?: string[] }>> {
  try {
    const viewer = viewerOf(await requireActionUser());
    const done = await sendInvitations(getDb(), viewer, roomId, inviteeIds);
    refresh(roomId);
    const skipped = done.skipped.length ? ` Not sent to ${done.skipped.join(", ")}: their link was made before Vulpes saved links, so make them a new one first.` : "";
    return { ok: true, ...done, notice: `${done.sent.length === 1 ? `${done.sent[0]}'s invitation is on its way` : `${done.sent.length} invitations are on their way`}.${skipped}` };
  } catch (err) {
    return actionError(err, "Could not send the invitations.");
  }
}

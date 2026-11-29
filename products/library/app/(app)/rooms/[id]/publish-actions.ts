"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { removePlannedPerson } from "@/lib/rooms/prepare";
import { publishPreparedRoom } from "@/lib/rooms/publish-prepared";
import { roomFacts } from "@/lib/rooms/builder";
import { openJoinsSaid } from "@/lib/rooms/open-link-limit";
import { makeJoinLink, publishRoom, ROOM_ACCESS, roomById, roomLinkAgain, RoomRefusal, setOpenJoinsHourly, setRoomAccess, unpublishRoom, type RoomAccessMode } from "@/lib/rooms/rooms";

/**
 * A prepared room's two actions on its page (release 7, item 6; lib/rooms/prepare.ts): a person publishes it, the one
 * door out, or takes someone off the people it was prepared for before then. Each asks for its person itself.
 */

const refresh = (roomId: string) => {
  revalidatePath("/rooms");
  revalidatePath(`/rooms/${roomId}`, "layout");
};

export async function publishPreparedAction(roomId: string, send: boolean): Promise<ActionState> {
  try {
    const done = await publishPreparedRoom(getDb(), viewerOf(await requireActionUser()), roomId, { send });
    refresh(roomId);
    const notice = !done.invited
      ? "It is published. Share it to add the people it is for."
      : done.sent
        ? `It is published, and ${done.sent === 1 ? "1 invitation is" : `${done.sent} invitations are`} on the way.`
        : "It is published. Copy each person's link from People to send it.";
    return { ok: true, notice };
  } catch (err) {
    return actionError(err, "The room was not published.");
  }
}

export async function removePlannedPersonAction(roomId: string, personId: string): Promise<ActionState> {
  try {
    await removePlannedPerson(getDb(), viewerOf(await requireActionUser()), roomId, personId);
    refresh(roomId);
    return { ok: true };
  } catch (err) {
    return actionError(err, "They were not taken off.");
  }
}

/** The answer of an action that sets who can open the room: its link to copy, or null when only named people may. */
export type AccessAnswer = { ok: true; link: string | null; notice?: string } | { ok: false; error: string; /** The room has a link that cannot be shown again: `newRoomLinkAction` makes another. */ unreadable?: boolean };

const refusal = (err: unknown, fallback: string): { ok: false; error: string } => ({ ok: false, error: actionError(err, fallback).error ?? fallback });
const modeOf = (access: string): RoomAccessMode => {
  if (!(ROOM_ACCESS as readonly string[]).includes(access)) throw new RoomRefusal("Choose who can open the room.");
  return access as RoomAccessMode;
};

/**
 * Publishes a room a person made (lib/rooms/rooms.ts `publishRoom`), with who can open it. `domain` is the company's
 * email domain typed in the dialog, saved first when that way in is chosen and the room names none yet.
 */
export async function publishRoomAction(roomId: string, access: string, domain: string): Promise<AccessAnswer> {
  try {
    const db = getDb();
    const viewer = viewerOf(await requireActionUser());
    const mode = modeOf(access);
    const room = await roomById(db, roomId);
    if (!room || room.organisationId !== viewer.organisationId) throw new RoomRefusal("No such room.");
    // The domain and the publishing are one step (lib/rooms/rooms.ts): a refusal keeps neither.
    const link = await publishRoom(db, viewer, roomId, mode, await roomFacts(db, room), new Date(), mode === "domain" ? domain : undefined);
    refresh(roomId);
    return { ok: true, link };
  } catch (err) {
    return refusal(err, "The room was not published.");
  }
}

/** Changes who can open a published room. */
export async function setAccessAction(roomId: string, access: string, domain: string): Promise<AccessAnswer> {
  try {
    const db = getDb();
    const viewer = viewerOf(await requireActionUser());
    const mode = modeOf(access);
    const link = await setRoomAccess(db, viewer, roomId, mode, new Date(), mode === "domain" ? domain : undefined);
    refresh(roomId);
    return { ok: true, link };
  } catch (err) {
    return refusal(err, "Who can open it did not change.");
  }
}

/** How many new people the room's open link lets in each hour (0099): the number as sent, checked and saved by `setOpenJoinsHourly`. */
export async function setOpenJoinsAction(roomId: string, value: string | number): Promise<ActionState & { hourly?: number }> {
  try {
    const hourly = await setOpenJoinsHourly(getDb(), viewerOf(await requireActionUser()), roomId, value);
    refresh(roomId);
    return { ok: true, hourly, notice: `Saved. The room's link now lets in ${openJoinsSaid(hourly)}.` };
  } catch (err) {
    return actionError(err, "The number did not change.");
  }
}

/** The room's link, to copy again. */
export async function roomLinkAgainAction(roomId: string): Promise<AccessAnswer> {
  try {
    const link = await roomLinkAgain(getDb(), viewerOf(await requireActionUser()), roomId);
    if (!link) return { ok: false, unreadable: true, error: "This room has a link, and it still works for whoever holds it, but it can't be shown again here. Make a new link to have one to copy: the old one then stops." };
    return { ok: true, link };
  } catch (err) {
    return refusal(err, "The link was not copied.");
  }
}

/** A new link for the room, made on purpose: the one before stops for everyone holding it (lib/rooms/rooms.ts `makeJoinLink`). */
export async function newRoomLinkAction(roomId: string): Promise<AccessAnswer> {
  try {
    const link = await makeJoinLink(getDb(), viewerOf(await requireActionUser()), roomId);
    refresh(roomId);
    return { ok: true, link };
  } catch (err) {
    return refusal(err, "No new link was made.");
  }
}

export async function unpublishRoomAction(roomId: string): Promise<ActionState> {
  try {
    await unpublishRoom(getDb(), viewerOf(await requireActionUser()), roomId);
    refresh(roomId);
    return { ok: true, notice: "It is unpublished. Every link to it now says the room has closed." };
  } catch (err) {
    return actionError(err, "The room was not unpublished.");
  }
}

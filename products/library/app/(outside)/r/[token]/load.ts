import { cache } from "react";
import { cookies } from "next/headers";
import { getDb } from "@/lib/db/client";
import { VISIT_COOKIE } from "@/lib/outsiders/session";
import { accentStyle, lookOf, type RoomLook } from "@/lib/rooms/look";
import { roomPath } from "@/lib/outsiders/session";
import type { RoomRow } from "@/lib/rooms/rooms";
import type { Door } from "@/components/rooms/VisitorShell";
import { readerFields, type ReaderFields } from "@/lib/rooms/reader";
import { ownerOf } from "@/lib/rooms/rooms";
import { markArrived } from "@/lib/rooms/invitees";
import { visitRoom, type RoomVisit } from "@/lib/rooms/visitor";

/** The visit behind this link and its cookie, once per request (lib/rooms/visitor.ts). */
export const loadVisit = cache(async (token: string): Promise<RoomVisit> => {
  const v = await visitRoom(getDb(), token, (await cookies()).get(VISIT_COOKIE)?.value);
  // Someone who came by an open link and is served the room at their own link has opened it (lib/rooms/invitees.ts `markArrived`).
  if (v.step === "open" && !v.preview) await markArrived(getDb(), v.room, v.invitee);
  return v;
});

export type OpenRoomVisit = Extract<RoomVisit, { step: "open" }>;

/** What every page of an open room draws around itself: its look, whom to write to, and the reader's fields. */
export const loadChrome = cache(async (v: OpenRoomVisit): Promise<{ look: RoomLook; contact: string | null; fields: ReaderFields }> => {
  const db = getDb();
  const look = await lookOf(db, v.room);
  const contact = v.room.contactEmail ?? (await ownerOf(db, v.room))?.email ?? null;
  return { look, contact, fields: readerFields(v.invitee, v.room.preparedFor) };
});

/**
 * What a step on the way in wears (saying who you are, the code, a room that has closed): the look of the room
 * behind it, its accent and its logo, so nobody meets a change of style at the door (owner).
 * Appearance only: the step's words and its checks are its own. A link that opens nothing has no room and wears none.
 */
export const loadDoor = cache(async (token: string, room: RoomRow, organisation: string): Promise<Door> => {
  const look = await lookOf(getDb(), room);
  const base = roomPath(token);
  return {
    at: base,
    accent: accentStyle(look.accent),
    name: look.name,
    organisation,
    logo: look.logo ? { src: `${base}/logo?v=${look.logo.sha256.slice(0, 12)}`, external: false } : look.logoUrl ? { src: look.logoUrl, external: true } : null,
  };
});

import { cache } from "react";
import { cookies, headers } from "next/headers";
import { isLinkPreviewFetcher } from "@codefox/shared/http/link-preview.ts";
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

export const loadVisit = cache(async (token: string): Promise<RoomVisit> => {
  const v = await visitRoom(getDb(), token, (await cookies()).get(VISIT_COOKIE)?.value);
  // A link-preview fetcher is not a visitor, so it must not mark the invitee as arrived.
  if (v.step === "open" && !v.preview && !isLinkPreviewFetcher((await headers()).get("user-agent"))) await markArrived(getDb(), v.room, v.invitee);
  return v;
});

export type OpenRoomVisit = Extract<RoomVisit, { step: "open" }>;

export const loadChrome = cache(async (v: OpenRoomVisit): Promise<{ look: RoomLook; contact: string | null; fields: ReaderFields }> => {
  const db = getDb();
  const look = await lookOf(db, v.room);
  const contact = v.room.contactEmail ?? (await ownerOf(db, v.room))?.email ?? null;
  return { look, contact, fields: readerFields(v.invitee, v.room.preparedFor) };
});

/** The way in wears the room's accent and logo. A link that opens nothing has no room and wears none. */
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

import Link from "next/link";
import type { Viewer } from "@/lib/spaces/access";
import { getDb } from "@/lib/db/client";
import { roomsEnabled } from "@/lib/rooms/enabled";
import { listRooms } from "@/lib/rooms/rooms";

/**
 * A space's rooms, as one part of its scope line (den canon v9, 4.4): how many rooms show this space, linked to
 * the rooms list narrowed to it, so a client space and its rooms reach each other both ways (a room's head links
 * back to its space). Nothing while the space has none, or rooms are off; the rooms are those the person may see.
 */
export async function SpaceRooms({ spaceId, viewer }: { spaceId: string; viewer: Viewer }) {
  if (!roomsEnabled()) return null;
  const rooms = (await listRooms(getDb(), viewer)).filter((r) => r.space.id === spaceId);
  if (!rooms.length) return null;
  const href = rooms.length === 1 ? `/rooms/${rooms[0]!.id}` : `/rooms?space=${encodeURIComponent(rooms[0]!.space.slug)}`;
  return (
    <span className="lib-part">
      <Link href={href}>{rooms.length === 1 ? "1 room" : `${rooms.length} rooms`}</Link>
    </span>
  );
}

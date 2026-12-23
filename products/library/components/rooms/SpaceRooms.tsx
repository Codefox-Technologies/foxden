import Link from "next/link";
import type { Viewer } from "@/lib/spaces/access";
import { getDb } from "@/lib/db/client";
import { roomsEnabled } from "@/lib/rooms/enabled";
import { listRooms } from "@/lib/rooms/rooms";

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

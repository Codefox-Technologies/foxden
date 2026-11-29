/**
 * "Share this space" (owner: rooms are the way to share a space easily): a room for a space in one
 * action, with the whole space in it. It is `createRoom`, the room's one choice about keeping up, and
 * `addSpaceToRoom`, each under its own rules, so nothing here decides what may be shown: a space that holds no rooms,
 * or whose pages the viewer may not edit, is refused as it is from New room. A space with nothing that can show yet
 * still gets its room, empty, which fills as pages are saved when it keeps up.
 */
import type { Db } from "@/lib/db/client";
import type { RoomPreset } from "@/lib/db/schema";
import { getSpace, NotFoundError, type Viewer } from "@/lib/spaces/access";
import { usualKind } from "./room-types";
import { createRoom, RoomRefusal } from "./rooms";
import { addSpaceToRoom, setRoomKeepsUp, type WholeAdded } from "./whole";

export async function shareSpace(db: Db, viewer: Viewer, spaceId: string, opts: { name?: string; keepsUp: boolean; roomId?: string; /** The room type chosen in Share documents; the usual one when left out. */ preset?: RoomPreset | null }): Promise<{ roomId: string; whole: WholeAdded | null }> {
  const space = await getSpace(db, viewer, { id: spaceId });
  if (!space) throw new NotFoundError("space");
  const roomId = await createRoom(db, viewer, { spaceId: space.id, preset: opts.preset || (await usualKind(db, viewer.organisationId)), name: opts.name?.trim() || space.name, preparedFor: null, id: opts.roomId });
  if (opts.keepsUp) await setRoomKeepsUp(db, viewer, roomId, true);
  try {
    return { roomId, whole: await addSpaceToRoom(db, viewer, roomId, space.id) };
  } catch (err) {
    // Nothing in it can show yet (a snapshot of nothing is refused): the room stands, ready for pages.
    if (err instanceof RoomRefusal) return { roomId, whole: null };
    throw err;
  }
}

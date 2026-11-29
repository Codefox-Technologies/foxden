/**
 * Deleting a room and bringing it back, over MCP (the owner's rule: everything a person can do on screen an agent can
 * do over MCP;: the room's page had Delete room with Undo, and no tool did either): `delete_room` and
 * `restore_room`. Each runs the function the room's page runs (lib/rooms/rooms.ts `deleteRoom`, `restoreRoom`), as
 * the caller, with the caller's own right on the room (its owner, or a manager of its space), and is audited as the
 * page's action is (`room.deleted`, `room.restored`).
 *
 * A deletion is soft (0044), as on screen: every link of the room answers as an unknown link does and nothing about
 * it is sent, while its visits and its history stay. The screen's Undo is `restoreRoom`, and so is the Rooms list's
 * Deleted filter, with no time limit: `restore_room` is that same way back, for as long as the room is kept.
 * `list_rooms` with `deleted: true` lists the deleted rooms the caller may see.
 *
 * One rule more than a person on screen has, as for a room's door (./room-publish.ts): an MCP caller deletes or
 * restores a room only in a space whose type lets AI write directly (`aiPublishesIn`). Elsewhere the room stays as
 * it is and the refusal says who does it instead: a person, on the room's page.
 */
import { getDb, type Db } from "@/lib/db/client";
import { PublishIsAPersons, PUBLISH_IS_A_PERSONS, aiPublishesIn } from "@/lib/rooms/publish-prepared";
import { deleteRoom, deletionSummary, restoreRoom, roomFor, RoomRefusal, type RoomAccess } from "@/lib/rooms/rooms";
import { NotFoundError } from "@/lib/spaces/access";
import { iso, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, oncePerKey, refuse, refuseThrown, str, viewerOf, WRITE, type Tool } from "./answer";
import type { McpCtx } from "./auth";
import { NOT_FOUND_ROOM, ROOM_ARG, roomAnswer } from "./room-publish";

/** Deleting stops every link people hold to the room: said to a client as destructive, and retried with its key. */
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;

/** What an MCP caller is told where the room's space does not let AI write directly. */
export const DELETING_IS_A_PERSONS = "Deleting a room and restoring one are a person's here: AI does these only in a space where it writes directly. Leave the room as it is: a person who manages it does this on its page, or from the Rooms list's Deleted filter.";

const NOT_MANAGER = () => refuse("forbidden", "Only the room's owner and the people managing its space delete it or restore it.");

type Found = { ok: true; access: RoomAccess } | { ok: false; refusal: ReturnType<typeof refuse> };

/** The room, deleted or not, for a caller who may delete or restore it. Asked before anything is written. */
async function roomToClose(ctx: McpCtx, args: Record<string, unknown>): Promise<Found> {
  const id = str(args.room);
  if (!id) return { ok: false, refusal: refuse("invalid-argument", "Name the room: room is its id (rom_...), as list_rooms gives it.") };
  const db = getDb();
  const viewer = viewerOf(ctx);
  const access = await roomFor(db, viewer, id, { deleted: true });
  if (!access) return { ok: false, refusal: NOT_FOUND_ROOM() };
  if (!access.manage) return { ok: false, refusal: NOT_MANAGER() };
  try {
    await aiPublishesIn(db, viewer, access.space);
  } catch (e) {
    if (e instanceof RoomRefusal) return { ok: false, refusal: refuse("forbidden", e.message.replace(PUBLISH_IS_A_PERSONS, DELETING_IS_A_PERSONS), {}, { fix: null, who: e instanceof PublishIsAPersons ? "a-person" : "you" }) };
    throw e;
  }
  return { ok: true, access };
}

const thrown = (e: unknown, fallback: string) => {
  if (e instanceof NotFoundError) return NOT_FOUND_ROOM();
  if (e instanceof RoomRefusal) return refuseThrown(e, fallback);
  throw e;
};

/** A deleted room as a tool answers it: enough to name it and bring it back, and nothing of its links or its people's addresses. */
const deletedAnswer = (access: RoomAccess) => ({
  id: access.room.id,
  name: access.room.name,
  space: { id: access.space.id, slug: access.space.slug, name: access.space.name },
  deleted_at: access.room.deletedAt ? iso(access.room.deletedAt) : null,
});

export const deleteRoomTool: Tool = {
  def: {
    name: "delete_room",
    title: "Delete a room",
    description:
      "Delete a room you manage, as Delete room does on its page. From now every link to it, each person's, the room's own and its preview, answers as a link that never was, and nothing more is sent about it. " +
      "Nothing is erased: its people, its visits and its history are kept, and restore_room brings the room back with every link working as it did, at any time (list_rooms with deleted: true lists the rooms that can be restored). " +
      "The answer says how many people's links stopped and how many visits are kept: tell the person. To take a room offline and keep it in the list, use unpublish_room instead. " +
      "Only in a space where AI writes directly; elsewhere a person does it on the room's page. It sends nothing.",
    inputSchema: {
      type: "object",
      properties: { room: ROOM_ARG, idempotency_key: { type: "string", description: keyDescription } },
      required: ["room", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    const found = await roomToClose(ctx, args);
    if (!found.ok) return found.refusal;
    const { room } = found.access;
    const viewer = viewerOf(ctx);
    let went: { people: number; visits: number } | null = null;
    let receipt: Awaited<ReturnType<typeof oncePerKey>>;
    try {
      // The receipt and the deletion are one transaction: a refusal leaves neither, and a retry racing the first call waits for it.
      receipt = await oncePerKey(viewer, keyOf(args)!, room.spaceId, ["delete_room", args], async (tx) => {
        if (room.deletedAt) return;
        const summary = await deletionSummary(tx, viewer, room.id);
        await deleteRoom(tx as unknown as Db, viewer, room.id);
        went = { people: summary.people.length, visits: summary.visits };
      });
    } catch (e) {
      return thrown(e, "The room was not deleted.");
    }
    if (!receipt.ok) return KEY_REUSED();
    const now = await roomFor(getDb(), viewer, room.id, { deleted: true });
    if (!now) return NOT_FOUND_ROOM();
    const done = went as { people: number; visits: number } | null;
    // A retry, or a room that was deleted already: said as it stands now, never as if it were deleted twice.
    if (!now.room.deletedAt) return json({ room: deletedAnswer(now), state: "active", replayed: true, message: `This key already ran, and ${now.room.name} has been restored since.` });
    return json({
      room: deletedAnswer(now),
      state: "deleted",
      ...(done ? { went: { links_stopped_for_people: done.people, visits_kept: done.visits } } : {}),
      replayed: receipt.replayed,
      message: done
        ? `${now.room.name} is deleted: every link to it now answers as one that never was${done.people ? ` (${done.people === 1 ? "1 person's link" : `${done.people} people's links`} stopped)` : ""}, and nothing was sent. Its visits and history are kept. restore_room with its id (${now.room.id}) brings it back with every link as it was.`
        : `${now.room.name} is deleted already. restore_room with its id (${now.room.id}) brings it back with every link as it was.`,
    });
  },
};

export const restoreRoomTool: Tool = {
  def: {
    name: "restore_room",
    title: "Restore a deleted room",
    description:
      "Bring back a room you manage that was deleted (delete_room, or Delete room on its page): the Undo its page offers. The room returns exactly as it was, published or not, and every link it had answers again as before. " +
      "Give the room's id, as delete_room answered it or as list_rooms with deleted: true lists it. There is no time limit: a deleted room is kept. " +
      "Only in a space where AI writes directly; elsewhere a person does it from the Rooms list's Deleted filter. It sends nothing.",
    inputSchema: {
      type: "object",
      properties: { room: ROOM_ARG, idempotency_key: { type: "string", description: keyDescription } },
      required: ["room", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    const found = await roomToClose(ctx, args);
    if (!found.ok) return found.refusal;
    const { room } = found.access;
    const viewer = viewerOf(ctx);
    let restored = false;
    let receipt: Awaited<ReturnType<typeof oncePerKey>>;
    try {
      receipt = await oncePerKey(viewer, keyOf(args)!, room.spaceId, ["restore_room", args], async (tx) => {
        if (!room.deletedAt) return;
        await restoreRoom(tx as unknown as Db, viewer, room.id);
        restored = true;
      });
    } catch (e) {
      return thrown(e, "The room was not restored.");
    }
    if (!receipt.ok) return KEY_REUSED();
    const now = await roomFor(getDb(), viewer, room.id, { deleted: true });
    if (!now) return NOT_FOUND_ROOM();
    if (now.room.deletedAt) return json({ room: deletedAnswer(now), state: "deleted", was: "deleted", replayed: true, message: `This key already ran, and ${now.room.name} has been deleted again since. restore_room with a new key brings it back.` });
    return json({
      room: roomAnswer(now.room),
      state: "active",
      was: restored || receipt.replayed ? "deleted" : "active",
      replayed: receipt.replayed,
      message: restored || receipt.replayed ? `${now.room.name} is back as it was, and every link it had answers again. Nothing was sent.` : `${now.room.name} was not deleted: it is as it was.`,
    });
  },
};

export const roomDeleteTools: Tool[] = [deleteRoomTool, restoreRoomTool];

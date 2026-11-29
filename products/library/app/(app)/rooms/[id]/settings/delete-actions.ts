"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { bulkState, type BulkState } from "@/lib/bulk";
import { deleteRoom, deleteRooms, restoreRoom, restoreRooms } from "@/lib/rooms/rooms";

/** Delete room and its Undo (rooms redesign §8): soft, by its owner and its space's managers (lib/rooms/rooms.ts decides). */
export async function deleteRoomAction(roomId: string): Promise<ActionState> {
  try {
    await deleteRoom(getDb(), viewerOf(await requireActionUser()), roomId);
    revalidatePath("/rooms");
    return { ok: true };
  } catch (err) {
    return actionError(err, "Could not delete the room.");
  }
}

export async function restoreRoomAction(roomId: string): Promise<ActionState> {
  try {
    await restoreRoom(getDb(), viewerOf(await requireActionUser()), roomId);
    revalidatePath("/rooms");
    revalidatePath(`/rooms/${roomId}`, "layout");
    return { ok: true };
  } catch (err) {
    return actionError(err, "Could not bring the room back.");
  }
}

/** The Rooms list's picked rooms deleted (its bulk bar), each with `deleteRoom`'s own check; Undo is `restoreRoomsAction`. */
export async function deleteRoomsAction(roomIds: string[]): Promise<BulkState> {
  try {
    const outcome = await deleteRooms(getDb(), viewerOf(await requireActionUser()), roomIds);
    revalidatePath("/rooms");
    return bulkState(outcome, "Could not delete the room.");
  } catch (err) {
    return actionError(err, "Could not delete the rooms.");
  }
}

export async function restoreRoomsAction(roomIds: string[]): Promise<BulkState> {
  try {
    const outcome = await restoreRooms(getDb(), viewerOf(await requireActionUser()), roomIds);
    revalidatePath("/rooms");
    return bulkState(outcome, "Could not bring the room back.");
  } catch (err) {
    return actionError(err, "Could not bring the rooms back.");
  }
}

"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import type { RoomPreset } from "@/lib/db/schema";
import { addRoomType, deleteRoomType, setRoomTypeOffered, setUsualRoomType } from "@/lib/rooms/room-types";
import { MAX_DAYS } from "@/lib/rooms/room-type-words";
import { RoomRefusal, setPreset } from "@/lib/rooms/rooms";

/**
 * Settings, Room types (lib/rooms/room-types.ts): a manager's changes to what a new room starts with. Each asks who
 * is acting and leaves the checks to the service, which refuses anyone who cannot manage Library.
 */

const text = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const on = (form: FormData, key: string) => form.get(key) === "on";

/** The number of days beside a choice that needs one. */
function days(raw: string, what: string): number {
  const n = Number(raw);
  if (!raw || !Number.isInteger(n) || n < 1 || n > MAX_DAYS) throw new RoomRefusal(`${what}: say how many days, as a whole number from 1 to ${MAX_DAYS.toLocaleString("en-GB")}.`);
  return n;
}

const changed = () => {
  revalidatePath("/settings/room-types");
  revalidatePath("/rooms");
};

/** One Save for a type: a new one of the organisation's own when `kind` is null, else that type's name and settings. */
export async function saveRoomTypeAction(kind: RoomPreset | null, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const name = text(form, "name");
    const input = {
      name,
      description: text(form, "description") || null,
      verifyEveryVisit: on(form, "verifyEveryVisit"),
      downloads: on(form, "downloads"),
      watermark: on(form, "watermark"),
      print: on(form, "print"),
      // "Never" and "For the life of the room" send no number, whatever the box last held.
      expiryDays: text(form, "closes") === "after" ? days(text(form, "expiryDays"), "When it closes") : null,
      retentionDays: text(form, "keeps") === "days" ? days(text(form, "retentionDays"), "How long visit records are kept") : null,
    };
    if (kind) await setPreset(getDb(), viewerOf(user), kind, input);
    else await addRoomType(getDb(), viewerOf(user), input);
    changed();
    return { ok: true, notice: kind ? `Saved. Rooms made as ${name} from now on start this way.` : `Added. ${name} is offered whenever someone makes a room.` };
  } catch (err) {
    return actionError(err, "Could not save the room type.");
  }
}

/** The type new rooms start from unless their maker picks another. */
export async function setUsualRoomTypeAction(kind: RoomPreset): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await setUsualRoomType(getDb(), viewerOf(user), kind);
    changed();
    return { ok: true };
  } catch (err) {
    return actionError(err, "Could not change which type new rooms start from.");
  }
}

/** Stops offering a type to new rooms, or offers it again. */
export async function setRoomTypeOfferedAction(kind: RoomPreset, offered: boolean): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await setRoomTypeOffered(getDb(), viewerOf(user), kind, offered);
    changed();
    return { ok: true };
  } catch (err) {
    return actionError(err, offered ? "Could not offer the room type again." : "Could not hide the room type.");
  }
}

/** Deletes one of the organisation's own types that no room was made from. */
export async function deleteRoomTypeAction(kind: RoomPreset): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await deleteRoomType(getDb(), viewerOf(user), kind);
    changed();
    return { ok: true };
  } catch (err) {
    return actionError(err, "Could not delete the room type.");
  }
}

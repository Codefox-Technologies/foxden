import type { Metadata } from "next";
import { requireAdminPageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { roomTypes } from "@/lib/rooms/room-types";
import { RoomTypes } from "@/components/settings/RoomTypes";
import { SettingsFrame } from "@/components/settings/SettingsFrame";

export const metadata: Metadata = { title: "Room types" };

/**
 * Settings, Room types, a manager's (0098; lib/rooms/room-types.ts): what a new room starts with.
 * The company's types as a list, each saying what it does in a sentence, the one new rooms start from marked;
 * a type is changed, added, hidden or deleted from its row (`RoomTypes`). Anyone else is answered as if the page
 * were not there.
 */
export default async function RoomTypesSettingsPage() {
  const user = await requireAdminPageUser();
  const types = await roomTypes(getDb(), user.organisationId);
  return (
    <SettingsFrame page="room-types" manage description="What a new room starts with. Whoever makes a room picks one of these, or takes the one marked.">
      <RoomTypes types={types} />
    </SettingsFrame>
  );
}

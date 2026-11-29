import { cache } from "react";
import { notFound } from "next/navigation";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { roomsEnabled } from "@/lib/rooms/enabled";
import { roomFor } from "@/lib/rooms/rooms";

/** The room this person may see, once per request; a room they may not see is a 404, as one that does not exist. */
export const loadRoom = cache(async (id: string) => {
  const user = await requirePageUser();
  if (!roomsEnabled()) notFound();
  const viewer = viewerOf(user);
  const access = await roomFor(getDb(), viewer, id);
  if (!access) notFound();
  return { user, viewer, ...access };
});

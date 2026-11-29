import { cache } from "react";
import { and, eq } from "drizzle-orm";
import { email as mailConfig } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { contentsLine } from "@/lib/rooms/builder";
import { plannedPeople } from "@/lib/rooms/prepare";
import type { RoomRow } from "@/lib/rooms/rooms";
import type { PlannedPerson } from "@/components/rooms/PreparedRoom";

/**
 * What a held room's page draws (release 7, item 6), once per request: who prepared it, the people it was prepared
 * for, and what they will open, in the words of the viewer, who becomes its owner by publishing it. Null for a room
 * that is not held.
 */
export const preparedData = cache(async (room: RoomRow, viewerName: string): Promise<{ by: string; as: "draft" | "suggestion"; people: PlannedPerson[]; contents: string; mail: boolean } | null> => {
  if (!room.held || !room.preparedBy || !room.preparedAs) return null;
  const db = getDb();
  const [who] = await db.select({ name: users.name, kind: users.kind }).from(users).where(and(eq(users.organisationId, room.organisationId), eq(users.id, room.preparedBy)));
  // A person's own Claude is the person's: said as their AI, never as them.
  const by = who ? (who.kind === "agent" ? who.name : `${who.name}'s AI`) : "an agent";
  const [people, contents] = await Promise.all([plannedPeople(db, room), contentsLine(db, room, viewerName.split(/\s+/)[0] ?? viewerName, true)]);
  // Said to the person about to publish it, who becomes its owner (readiness L28).
  return { by, as: room.preparedAs, people, contents: contents.owner, mail: mailConfig() !== null };
});

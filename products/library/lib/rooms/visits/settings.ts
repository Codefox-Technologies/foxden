/**
 * A room's own alert settings, its owner's and its space managers' to change: which kinds
 * of alert it sends its owner, and the Slack channel they also go to while the operator has set a bot token.
 */
import { eq } from "drizzle-orm";
import { slack } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { rooms } from "@/lib/db/schema";
import { recordRoom, requireRoomManager, RoomRefusal } from "@/lib/rooms/rooms";
import type { Viewer } from "@/lib/spaces/access";
import { ALERT_KINDS } from "./alert-words";

export { ALERT_KINDS };


const CHANNEL = /^#?[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;

export async function setRoomAlerts(db: Db, viewer: Viewer, roomId: string, input: { kinds: readonly string[]; slackChannel: string }): Promise<void> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  const kinds = ALERT_KINDS.filter((k) => input.kinds.includes(k));
  const channel = input.slackChannel.trim() || null;
  if (channel && !CHANNEL.test(channel)) throw new RoomRefusal("A Slack channel is its name (#room-alerts) or its id (C0123ABCD).");
  if (channel && !slack()) throw new RoomRefusal("Slack is not connected to this Vulpes, so nothing can be sent there. Whoever runs it can connect it.");
  await db.transaction(async (tx) => {
    await tx.update(rooms).set({ alertKinds: kinds, slackChannel: channel, updatedAt: new Date() }).where(eq(rooms.id, room.id));
    await recordRoom(tx, viewer, "room.alerts", room.id, { kinds, slackChannel: channel });
  });
}

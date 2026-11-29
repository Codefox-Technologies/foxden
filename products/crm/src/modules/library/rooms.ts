import { libraryNewRoomPath } from "@codefox/shared/contracts/library-fennec.ts";
import { and, desc, eq, sql as dsql } from "drizzle-orm";
import { env, features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { activities } from "@/db/schema";
import { isRoomVisitRow } from "@/modules/document-views/read";

/**
 * A deal's rooms in Library, as its room card shows them (phase 2's deal rooms): read back off the
 * timeline, where each room's visits already are, so Fennec keeps no copy of Library's rooms.
 */
export interface DealRoom {
  roomId: string;
  name: string;
  visits: number;
  /** Distinct people who visited. */
  people: number;
  lastVisitAt: Date;
}

export async function dealRooms(db: DbOrTx, dealId: string): Promise<DealRoom[]> {
  const rows = await db
    .select({
      roomId: dsql<string>`${activities.payload}->>'roomId'`,
      name: dsql<string>`max(${activities.payload}->>'roomName')`,
      visits: dsql<number>`count(*)::int`,
      people: dsql<number>`count(distinct ${activities.payload}->>'inviteeId')::int`,
      lastVisitAt: dsql<Date>`max(${activities.occurredAt})`,
    })
    .from(activities)
    .where(and(eq(activities.dealId, dealId), isRoomVisitRow()))
    .groupBy(dsql`${activities.payload}->>'roomId'`)
    .orderBy(desc(dsql`max(${activities.occurredAt})`))
    .limit(20);
  return rows.map((r) => ({ ...r, lastVisitAt: new Date(r.lastVisitAt) }));
}

/** Where the deal's New room button goes: Library's new room for this deal, or null while the pair is not set. */
export function newRoomUrl(dealId: string): string | null {
  const origin = env().LIBRARY_ORIGIN;
  return origin && features.libraryPair() ? `${origin.replace(/\/+$/, "")}${libraryNewRoomPath(dealId)}` : null;
}

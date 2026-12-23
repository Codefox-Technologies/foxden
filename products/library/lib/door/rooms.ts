/**
 * The rooms on a client's page: those they were invited to by name, at the address they proved. Each room's own rules
 * decide whether it is shown and what it asks (`visitRoom`); the door only saves them finding the link and a second code.
 */
import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { invitees } from "@/lib/db/schema";
import { passStepIn, roomPath, type CookieToSet } from "@/lib/outsiders/session";
import { tokenHash } from "@/lib/rooms/aliases";
import type { InviteeRow } from "@/lib/rooms/invitees";
import { roomLinkBox } from "@/lib/rooms/link-box";
import { provedFor, visitRoom } from "@/lib/rooms/visitor";
import type { DoorVisitor } from "./session";

export interface DoorRoom {
  id: string;
  name: string;
  closes: Date | null;
  lastSeenAt: Date | null;
}

const ROOMS_MAX = 100;

/** An address typed at an open link (`unverified`) was somebody's word, so that invitation is not theirs to open here. */
const theirs = (who: DoorVisitor) => and(eq(invitees.organisationId, who.organisationId), eq(invitees.email, who.email), isNull(invitees.revokedAt), sql`${invitees.unverified} IS NOT TRUE`, isNotNull(invitees.tokenSealed));

function linkOf(invitee: InviteeRow): string | null {
  try {
    const token = roomLinkBox.decryptSecret(invitee.tokenSealed!);
    return tokenHash(token) === invitee.tokenHash ? token : null;
  } catch {
    return null;
  }
}

async function roomBehind(db: DbOrTx, invitee: InviteeRow, now: Date) {
  const token = linkOf(invitee);
  const visit = token ? await visitRoom(db, token, undefined, now) : null;
  return visit && (visit.step === "verify" || visit.step === "open") ? { token: token!, room: visit.room } : null;
}

export async function doorRooms(db: DbOrTx, who: DoorVisitor, now = new Date()): Promise<DoorRoom[]> {
  const mine = await db.select().from(invitees).where(theirs(who)).orderBy(desc(invitees.createdAt), desc(invitees.id)).limit(ROOMS_MAX);
  const out: DoorRoom[] = [];
  for (const invitee of mine) {
    const found = await roomBehind(db, invitee, now);
    if (found) out.push({ id: invitee.id, name: found.room.name, closes: found.room.expiresAt, lastSeenAt: invitee.lastSeenAt });
  }
  return out;
}

/** Where one of their rooms is, and the visit that opens it. A room that asks on every visit still asks, so it gets no visit. */
export async function openDoorRoom(db: DbOrTx, who: DoorVisitor, inviteeId: string, now = new Date()): Promise<{ path: string; visit: CookieToSet | null } | null> {
  const [invitee] = await db.select().from(invitees).where(and(theirs(who), eq(invitees.id, inviteeId)));
  const found = invitee ? await roomBehind(db, invitee, now) : null;
  if (!found) return null;
  const at = roomPath(found.token);
  const scope = { kind: "room" as const, roomId: found.room.id, inviteeId: invitee!.id, organisationId: who.organisationId };
  return { path: `${at}/`, visit: found.room.verifyEveryVisit ? null : await passStepIn(db, scope, at, undefined, { email: who.email }, now, provedFor(found.room)) };
}

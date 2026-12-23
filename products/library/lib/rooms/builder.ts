/**
 * What the room builder reads to say where a room stands (rooms redesign §1, `readiness()` in ./ready.ts): its
 * items, which of them no live step can open, its live invitations and whose link has left. Reads only.
 */
import { and, count, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { email as mailConfig } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { gateSteps, invitees, roomItems, roomPlannedPeople, rooms } from "@/lib/db/schema";
import { liveItems } from "./deliver";
import { liveSteps } from "./gate/engine";
import { itemOpens } from "./gate/opens";
import { readiness, type ReadinessFacts } from "./ready";
import type { RoomRow } from "./rooms";
import { roomClosed } from "./visitor";

/**
 * An invitation whose link has left: one the old data room made, one opened, sent or copied, or one made before
 * links were kept (0044), whose link was handed over as it was made.
 */
const linkLeft = sql<number>`count(*) filter (where ${invitees.legacyToken} or ${invitees.firstSeenAt} is not null or ${invitees.sentAt} is not null or ${invitees.linkCopiedAt} is not null or ${invitees.tokenSealed} is null)::int`;

/** The steps a visitor takes with an address a code proved. */
const NEEDS_A_CODE = ["corsac-sign", "deal-document", "verify-email"];

export async function roomFacts(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId" | "expiresAt">, now = new Date()): Promise<ReadinessFacts> {
  const of = (t: typeof roomItems | typeof gateSteps | typeof invitees) => and(eq(t.organisationId, room.organisationId), eq(t.roomId, room.id));
  const [items] = await db.select({ n: count(), gated: sql<number>`count(*) filter (where ${roomItems.gated})::int` }).from(roomItems).where(and(of(roomItems), isNull(roomItems.removedAt)));
  const [steps] = await db.select({ n: count() }).from(gateSteps).where(and(of(gateSteps), isNull(gateSteps.removedAt)));
  const [people] = await db.select({ n: count(), shared: linkLeft }).from(invitees).where(and(of(invitees), isNull(invitees.revokedAt)));
  // A held room's people are planned (0068): they have no link yet, so none has left.
  const [planned] = await db.select({ n: count() }).from(roomPlannedPeople).where(and(eq(roomPlannedPeople.organisationId, room.organisationId), eq(roomPlannedPeople.roomId, room.id)));
  // Only a code by email proves a visitor's address (gate/visit.ts `provedAddress`): without email, what asks for one opens to nobody.
  const mail = mailConfig() !== null;
  const [refs] = mail ? [{ n: 0 }] : await db.select({ n: count() }).from(roomItems).where(and(of(roomItems), isNull(roomItems.removedAt), isNotNull(roomItems.refApp)));
  const [coded] = mail ? [{ n: 0 }] : await db.select({ n: count() }).from(gateSteps).where(and(of(gateSteps), isNull(gateSteps.removedAt), inArray(gateSteps.kind, NEEDS_A_CODE)));
  const [own] = await db.select({ publishedAt: rooms.publishedAt, held: rooms.held }).from(rooms).where(and(eq(rooms.organisationId, room.organisationId), eq(rooms.id, room.id)));
  return {
    published: !!own?.publishedAt && !own.held,
    closed: roomClosed(room, now),
    items: items?.n ?? 0,
    // A gated item opens after the live steps up to its own; with none live, nothing opens it.
    lockedForEveryone: steps?.n ? 0 : (items?.gated ?? 0),
    needsMail: (refs?.n ?? 0) + (coded?.n ?? 0),
    people: (people?.n ?? 0) + (planned?.n ?? 0),
    shared: people?.shared ?? 0,
  };
}

export const roomReadiness = async (db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId" | "expiresAt">, now = new Date()) => readiness(await roomFacts(db, room, now));

/** The three states a person reads: a room ready to publish is still a draft, and so is one an agent holds until a person publishes it. */
export async function roomWord(db: DbOrTx, organisationId: string, room: { id: string; expiresAt: Date | null; held: boolean }, now = new Date()): Promise<"draft" | "published" | "closed"> {
  if (room.held) return "draft";
  const { state } = await roomReadiness(db, { id: room.id, organisationId, expiresAt: room.expiresAt }, now);
  return state === "shared" ? "published" : state === "closed" ? "closed" : "draft";
}

/**
 * What a room holds, for its invitation and the send dialog: "5 documents; 2 open after you accept the NDA; 1 opens
 * once Ada lets you in". `approver` is who an approval step waits on, by first name. `owner` says the same to the
 * room's owner, about the people it is for ("1 opens once you let them in"), never as if the owner were the visitor
 * (readiness L28); `you` is that the person reading it is the approver. The room's home (a custom room's own page, or
 * the doc a room opens with) is the room itself, not one of its documents, so it is not counted.
 */
export async function contentsLine(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">, approver: string, you = false): Promise<{ line: string; owner: string; items: number; afterNda: number; afterApproval: number }> {
  const [all, steps] = await Promise.all([liveItems(db, room), liveSteps(db, room)]);
  const items = all.filter((i) => !i.isHome);
  const opens = items.map((i) => itemOpens(i, steps));
  const afterApproval = opens.filter((o) => o.kind === "after" && o.approval).length;
  const afterNda = opens.filter((o) => o.kind === "after" && o.nda).length;
  const afterSteps = opens.filter((o) => o.kind === "after" && !o.nda && !o.approval).length;
  const open = (k: number) => `${k} ${k === 1 ? "opens" : "open"}`;
  const held = items.length || all.length === 0 ? `${items.length} ${items.length === 1 ? "document" : "documents"}` : "its own page";
  const line = [
    held,
    ...(afterNda ? [`${open(afterNda)} after you accept the NDA`] : []),
    ...(afterApproval ? [`${open(afterApproval)} once ${approver} lets you in`] : []),
    ...(afterSteps ? [`${open(afterSteps)} once you have taken the room's steps`] : []),
  ];
  const owner = [
    held,
    ...(afterNda ? [`${open(afterNda)} after they accept the NDA`] : []),
    ...(afterApproval ? [`${open(afterApproval)} once ${you ? "you let" : `${approver} lets`} them in`] : []),
    ...(afterSteps ? [`${open(afterSteps)} once they have taken the room's steps`] : []),
  ];
  return { line: line.join("; "), owner: owner.join("; "), items: items.length, afterNda, afterApproval };
}

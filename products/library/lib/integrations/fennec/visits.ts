/**
 * A room's visits on the Fennec deal's timeline (design §11.5), as the old data room
 * wrote them: one entry per visit, which Fennec keeps current from the snapshots Library sends at the
 * visit's moments, the same moments its owner's inbox entry is rewritten at (lib/rooms/visits/alerts.ts):
 * when it passes the room's threshold (an open), at most every `LIBRARY_ROOM_PROGRESS_MINUTES` while it is
 * read, when a question is asked, and when it ends. Each moment is one `library.deliver.fennec.room-visit`
 * job, keyed by the visit and the moment, built when the lane sends it, so it carries the visit as it
 * stands then; Fennec keeps the newest and rewrites the one entry. The words are the shared contract's
 * (`renderRoomVisitNote`), written in Fennec's business time zone.
 *
 * Nothing goes to Fennec without the pair set, for a room with neither a deal nor a visitor Fennec knows
 * (`invitees.fennec_contact_id`), or for a preview link (the owner's own look), as the old room skipped it.
 */
import { buildLibraryEvent, type LibraryRoomVisit } from "@codefox/shared/contracts/library-fennec.ts";
import { and, asc, eq, inArray } from "drizzle-orm";
import { fennecPeer } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { invitees, roomEvents, roomItems, roomQuestions, rooms, visitItems, visitPages, visits } from "@/lib/db/schema";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import type { InviteeRow } from "@/lib/rooms/invitees";
import type { RoomRow } from "@/lib/rooms/rooms";
import { isPreview } from "@/lib/rooms/visits/alerts";
import { servedItem } from "@/lib/rooms/visits/parts";
import { HOME_KEY, REACHED_SECONDS } from "@/lib/rooms/visits/track";
import { where } from "@/lib/rooms/visits/words";

/** Whether anything about this invitee's visits goes to Fennec. */
export const tellsFennec = (room: Pick<RoomRow, "fennecDealId" | "deletedAt">, invitee: Pick<InviteeRow, "fennecContactId" | "role">) =>
  fennecPeer() !== null && (!!room.fennecDealId || !!invitee.fennecContactId) && !isPreview(invitee) && !room.deletedAt;

/** One of a visit's moments, queued for Fennec in the transaction that caused it. */
export async function queueFennecVisit(tx: DbOrTx, at: { room: RoomRow; invitee: InviteeRow; visitId: string; now: Date }): Promise<void> {
  if (!tellsFennec(at.room, at.invitee)) return;
  await enqueueDelivery(tx, "library.deliver.fennec.room-visit", { organisationId: at.room.organisationId, visitId: at.visitId }, { idempotencyKey: `fennec-visit:${at.visitId}:${at.now.getTime()}` });
}

/** The same, for a visit known by its id (its progress and its end). */
export async function queueFennecVisitById(tx: DbOrTx, visitId: string, now: Date): Promise<void> {
  if (!fennecPeer()) return;
  const [row] = await tx
    .select({ invitee: invitees, room: rooms })
    .from(visits)
    .innerJoin(invitees, and(eq(invitees.organisationId, visits.organisationId), eq(invitees.id, visits.inviteeId)))
    .innerJoin(rooms, and(eq(rooms.organisationId, visits.organisationId), eq(rooms.id, visits.roomId)))
    .where(eq(visits.id, visitId));
  if (row) await queueFennecVisit(tx, { room: row.room, invitee: row.invitee, visitId, now });
}

/** The line the note carries to name the visit, as the old room's did ("dr-" and ten characters of its id). */
export const visitRef = (visitId: string) => `dr-${visitId.slice(visitId.indexOf("_") + 1).slice(0, 10)}`;

/** An item's title as the old room's note named it: the home is "Room home". */
export async function noteTitles(db: DbOrTx, organisationId: string, keys: readonly string[]): Promise<Map<string, string>> {
  const ids = [...new Set(keys.filter((k) => k !== HOME_KEY))];
  const rows = ids.length ? await db.select({ id: roomItems.id, title: roomItems.title }).from(roomItems).where(and(eq(roomItems.organisationId, organisationId), inArray(roomItems.id, ids))) : [];
  const out = new Map(rows.map((r) => [r.id, r.title]));
  out.set(HOME_KEY, "Room home");
  return out;
}

export const roomRef = (room: Pick<RoomRow, "id" | "name" | "preparedFor" | "fennecDealId">) => ({ id: room.id, name: room.name, preparedFor: room.preparedFor, dealId: room.fennecDealId });
export const visitorRef = (i: Pick<InviteeRow, "id" | "name" | "email" | "fennecContactId">) => ({ id: i.id, name: i.name, email: i.email, fennecContactId: i.fennecContactId });

/** The visit as it stands now, as `library.room.visit`; null when it has gone (retention) or should not be told. */
export async function visitEvent(db: DbOrTx, organisationId: string, visitId: string, opts: { id: string; now?: Date }): Promise<LibraryRoomVisit | null> {
  const [row] = await db
    .select({ visit: visits, invitee: invitees, room: rooms })
    .from(visits)
    .innerJoin(invitees, and(eq(invitees.organisationId, visits.organisationId), eq(invitees.id, visits.inviteeId)))
    .innerJoin(rooms, and(eq(rooms.organisationId, visits.organisationId), eq(rooms.id, visits.roomId)))
    .where(and(eq(visits.organisationId, organisationId), eq(visits.id, visitId)));
  if (!row || !tellsFennec(row.room, row.invitee)) return null;
  const { visit, invitee, room } = row;
  const reads = await db.select().from(visitItems).where(eq(visitItems.visitId, visitId)).orderBy(asc(visitItems.firstAt));
  const parts = await db.select().from(visitPages).where(eq(visitPages.visitId, visitId));
  const asked = await db.select().from(roomQuestions).where(eq(roomQuestions.visitId, visitId)).orderBy(asc(roomQuestions.createdAt));
  const downloads = await db
    .selectDistinct({ itemId: roomEvents.itemId, name: roomItems.downloadName })
    .from(roomEvents)
    .leftJoin(roomItems, and(eq(roomItems.organisationId, roomEvents.organisationId), eq(roomItems.id, roomEvents.itemId)))
    .where(and(eq(roomEvents.visitId, visitId), eq(roomEvents.kind, "download")));
  const titles = await noteTitles(db, organisationId, [...reads.map((r) => r.itemKey), ...asked.map((q) => q.itemKey), ...downloads.flatMap((d) => (d.itemId ? [d.itemId] : [])), visit.firstItem ?? HOME_KEY]);
  const titleOf = (key: string | null) => (key ? (titles.get(key) ?? "an item since removed") : "the room");
  const reader = { id: invitee.id, email: invitee.email };
  const partTitles = new Map<string, Map<string, string>>();
  for (const key of new Set([...parts.map((p) => p.itemKey), ...asked.filter((q) => q.part).map((q) => q.itemKey)])) {
    const served = await servedItem(db, room, reader, key);
    partTitles.set(key, new Map((served?.parts ?? []).map((p) => [p.id, p.title])));
  }
  const items = reads
    .filter((r) => r.seconds > 0)
    .map((r) => {
      const known = partTitles.get(r.itemKey) ?? new Map<string, string>();
      const mine = parts.filter((p) => p.itemKey === r.itemKey && p.seconds >= REACHED_SECONDS && p.part !== "locked").sort((a, b) => b.seconds - a.seconds);
      const pages = [...known.keys()].every((k) => /^\d+$/.test(k));
      return {
        title: titleOf(r.itemKey).slice(0, 300),
        seconds: r.seconds,
        depth: Math.min(1, Math.max(0, r.maxDepth)),
        parts: known.size && !known.has("locked") ? { reached: mine.length, of: known.size, unit: pages ? ("page" as const) : ("section" as const) } : null,
        most: mine.slice(0, 3).flatMap((p) => (known.get(p.part) ? [known.get(p.part)!.slice(0, 300)] : [])),
      };
    });
  return buildLibraryEvent({
    type: "library.room.visit",
    orgId: organisationId,
    id: opts.id,
    emittedAt: opts.now ?? new Date(),
    room: roomRef(room),
    invitee: visitorRef(invitee),
    visit: {
      id: visit.id,
      ref: visitRef(visit.id),
      startedAt: visit.startedAt.toISOString(),
      lastBeatAt: visit.lastBeatAt.toISOString(),
      endedAt: visit.endedAt?.toISOString() ?? null,
      browser: visit.browser.slice(0, 80),
      firstItem: titleOf(visit.firstItem ?? HOME_KEY).slice(0, 300),
      items,
      downloads: downloads.map((d) => ({ title: titleOf(d.itemId ?? HOME_KEY).slice(0, 300), pdf: /\.pdf$/i.test(d.name ?? "") })),
      questions: asked.map((q) => ({ body: q.body, on: where(titleOf(q.itemKey), q.part ? partTitles.get(q.itemKey)?.get(q.part) : null).slice(0, 700) })),
    },
  });
}

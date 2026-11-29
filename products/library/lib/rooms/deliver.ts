/**
 * What a room shows of one item to one invitee (design §11.1, §11.4, §17's room list). Every
 * view asks again, and every byte goes through the delivery boundary (lib/outsiders/deliver.ts), which
 * serves one pinned version and only what that version references. On top of it a room adds:
 *
 * - **Only what is published.** The item's pinned version, never a newer one its page has since, and
 *   never another page: a version not yet published to the room is not served (lib/rooms/publish.ts).
 * - **Only from where the room may draw.** The page must still be in the room's space or a space whose
 *   managers let rooms show its pages, and not marked internal or confidential (0059).
 * - **A gated item's body never leaves while the gate is shut.** `decide` (./gate/decide.ts) is asked
 *   every time; until it opens the item, the room serves its locked cut, or its title and summary alone. An
 *   item counts only the steps up to the one it opens after (`itemDecision`, 0044).
 * - **Withdrawn is withdrawn.** A removed item is not shown; a move or a purge withdraws an item
 *   (lib/write/pins.ts) and it reads "withdrawn" from then on.
 * - **A reference is the source's to give** (0041). An item that is a document another
 *   product keeps is `reference` here, gate permitting, and nothing more: whether this visitor may have it now is
 *   asked of Fennec or Corsac at every view (./references/deliver.ts), and its bytes are never stored.
 * - **A room that keeps up (0091, ./keeps-up.ts) changes which version, and nothing else.** While its managers have
 *   that on, a cut is the newest saved version of its page that may leave, chosen at this view, and a page that came
 *   in with a whole space or folder shows only while that entry still holds it. Every rule above is asked just the
 *   same: the page's space, its marks, its versions' flags, the gate. Off (every room until switched on), the
 *   pinned version is served exactly as before.
 */
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages, roomItems, roomPublications, rooms, type ReferenceApp, type ReferenceType } from "@/lib/db/schema";
import { keptFromRooms } from "@/lib/pages/classification";
import { deliverable, type DeliveredPage, type DeliveredVersion, type NotDelivered } from "@/lib/outsiders/deliver";
import { decide, type GateDecision } from "./gate/decide";
import { itemDecision, type GateView } from "./gate/engine";
import { anotherPartys, entryHolds, entryOf, keepUp, newestThatMayLeave, titleOf } from "./keeps-up";
import { sourceSpaceIds, type RoomRow } from "./rooms";

export type RoomItemRow = typeof roomItems.$inferSelect;

export type ItemView =
  /** Served: the open cut, or the locked cut while the gate is shut. */
  | { state: "open"; item: RoomItemRow; cut: "open" | "locked"; page: DeliveredPage; version: DeliveredVersion }
  /** A document another product keeps, gate permitting: the source decides at each view whether it goes to this visitor. */
  | { state: "reference"; item: RoomItemRow; reference: Reference }
  /** Gated and shut with no locked cut that may be served: the title and summary alone. */
  | { state: "locked"; item: RoomItemRow }
  | { state: "withdrawn"; item: RoomItemRow }
  | { state: "not-ready"; item: RoomItemRow };

export interface Reader {
  id: string;
  email: string;
}

/** What a reference is pinned to (0041): never "the latest", always one version and its SHA-256. */
export interface Reference {
  app: ReferenceApp;
  type: ReferenceType;
  /** The document's id in its product. */
  id: string;
  /** Fennec's version id; null for a Corsac signed document, which is its latest sealed revision. */
  versionId: string | null;
  sha256: string;
  /** Its title when it was pinned. */
  title: string;
}

/** The reference an item is, or null for a page item. */
export function referenceOf(item: RoomItemRow): Reference | null {
  if (item.pageId || !item.refApp || !item.refType || !item.refId || !item.refSha256 || !item.refTitle) return null;
  return { app: item.refApp, type: item.refType, id: item.refId, versionId: item.refVersionId, sha256: item.refSha256, title: item.refTitle };
}

/** Why a cut is not served beyond the boundary's own reasons: the page left the room's sources, or is marked internal or confidential. */
type CutRefusal = NotDelivered | { ok: false; reason: "withdrawn"; why: "not-a-source" | "internal" | "another-party" };


/**
 * One cut of an item, through the boundary, if the room may still serve it. `newest` is a room that keeps up (0091):
 * the newest saved version that may leave, in place of the pinned one. Never from another party's space, either way.
 */
export async function cutDelivery(db: DbOrTx, room: Pick<RoomRow, "organisationId" | "spaceId">, sources: ReadonlySet<string>, pageId: string | null, versionId: string | null, newest = false) {
  // A reference has no page: nothing of Library's to deliver.
  if (!pageId) return { ok: false, reason: "gone", why: "no-page" } as CutRefusal;
  const [page] = await db.select({ spaceId: pages.spaceId, audience: pages.audience, confidential: pages.confidential }).from(pages).where(and(eq(pages.organisationId, room.organisationId), eq(pages.id, pageId)));
  if (!page) return { ok: false, reason: "gone", why: "no-page" } as CutRefusal;
  if (!sources.has(page.spaceId)) return { ok: false, reason: "withdrawn", why: "not-a-source" } as CutRefusal;
  // Marked internal or confidential since it was added (0059): withdrawn, as a page that left the room's sources.
  if (keptFromRooms(page)) return { ok: false, reason: "withdrawn", why: "internal" } as CutRefusal;
  // One party's pages are that party's (G6), asked at every view, of a pinned item as of one that keeps up: adding a
  // page checks whose space it is in (lib/rooms/items.ts `checkCut`), but an item put in before that rule, or whose
  // space has become one party's since, was never asked. The room's own space is never another party's.
  if (await anotherPartys(db, room, page.spaceId)) return { ok: false, reason: "withdrawn", why: "another-party" } as CutRefusal;
  if (newest) return newestThatMayLeave(db, { organisationId: room.organisationId, pageId });
  return deliverable(db, { organisationId: room.organisationId, pageId }, versionId ? { versionId } : null);
}

/** The gate's decision for this item: from the view a page already asked for (this reader's), else asked now. */
const decisionFor = async (db: DbOrTx, room: RoomRow, reader: Reader, item: RoomItemRow, gate?: GateView): Promise<GateDecision> => (gate ? itemDecision(gate, item) : decide(db, { room, invitee: reader, item }));

/** What this invitee is shown of this item now. A page showing several items may pass this reader's gate view, which it already asked for. */
export async function itemView(db: DbOrTx, room: RoomRow, reader: Reader, item: RoomItemRow, sources?: ReadonlySet<string>, gate?: GateView): Promise<ItemView> {
  if (item.removedAt || item.withdrawnAt || item.roomId !== room.id) return { state: "withdrawn", item };
  // The room's draft front page is shown to nobody until its manager uses it (./front-design.ts), whatever row it has.
  if (item.pageId && item.pageId === room.frontDraftPageId) return { state: "withdrawn", item };
  const reference = referenceOf(item);
  if (reference) {
    // A reference has no locked cut: while its gate is shut it is its title and summary alone.
    if (item.gated && !(await decisionFor(db, room, reader, item, gate)).open) return { state: "locked", item };
    return { state: "reference", item, reference };
  }
  const from = sources ?? (await sourceSpaceIds(db, room));
  const newest = room.keepsUp === true;
  // A page that came in with a whole space or folder shows only while that entry still holds it (0091).
  if (newest && item.entryId && item.pageId) {
    const entry = await entryOf(db, item);
    if (entry && !(await entryHolds(db, entry, item.pageId))) return { state: "withdrawn", item };
  }
  if (item.gated) {
    const decision = await decisionFor(db, room, reader, item, gate);
    if (!decision.open) {
      if (!item.lockedPageId) return { state: "locked", item };
      const locked = await cutDelivery(db, room, from, item.lockedPageId, item.lockedVersionId, newest);
      return locked.ok ? { state: "open", item, cut: "locked", page: locked.page, version: locked.version } : { state: "locked", item };
    }
  }
  const open = await cutDelivery(db, room, from, item.pageId, item.versionId, newest);
  if (open.ok) return { state: "open", item, cut: "open", page: open.page, version: open.version };
  return open.reason === "not-ready" ? { state: "not-ready", item } : { state: "withdrawn", item };
}

/**
 * The room's live items, in its order: what a visitor's home lists (the home item first among them). In a room that
 * keeps up (0091), each whole space or folder is read again here: its pages in it now, in the tree's order, and
 * nothing of a page that may not show (`keepUp`).
 */
export async function liveItems(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">, opts: { /** Write nothing: a page that keeping up would bring in is left for the next view (`keepUp`). */ readOnly?: boolean } = {}): Promise<RoomItemRow[]> {
  const stored = await db
    .select()
    .from(roomItems)
    .where(and(eq(roomItems.organisationId, room.organisationId), eq(roomItems.roomId, room.id), isNull(roomItems.removedAt)))
    .orderBy(asc(roomItems.position));
  const known = room as Partial<RoomRow>;
  // A caller holding the whole row has said whether it keeps up; one holding only its id is answered from the row.
  const whole = known.keepsUp !== undefined && known.preset !== undefined && known.spaceId !== undefined ? (known as RoomRow) : ((await db.select().from(rooms).where(and(eq(rooms.organisationId, room.organisationId), eq(rooms.id, room.id))))[0] ?? null);
  if (!whole?.keepsUp) return stored;
  return (await keepUp(db, whole, stored, opts)).items;
}

/**
 * An item as it is named now. In a room that keeps up, a page that came in with a space or folder carries its page's
 * own title, so a page renamed is renamed in the room (a page added by itself keeps the title its owner gave it).
 * Only while the room still shows it: an item that is withdrawn (its page moved out of the entry, was put in the
 * trash or marked internal, its space stopped letting rooms show its pages, or nothing of it may leave) keeps the
 * title it has in the room, never one its page was given since, which nobody outside was meant to read.
 */
export async function namedNow<T extends RoomItemRow | null>(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">, item: T): Promise<T> {
  if (!item || !item.entryId || !item.pageId || item.withdrawnAt) return item;
  const known = room as Partial<RoomRow>;
  const whole = known.keepsUp !== undefined && known.spaceId !== undefined ? (known as RoomRow) : ((await db.select().from(rooms).where(and(eq(rooms.organisationId, room.organisationId), eq(rooms.id, room.id))))[0] ?? null);
  if (!whole?.keepsUp) return item;
  const entry = await entryOf(db, item);
  if (!entry || !(await entryHolds(db, entry, item.pageId))) return item;
  if (!(await cutDelivery(db, whole, await sourceSpaceIds(db, whole), item.pageId, null, true)).ok) return item;
  const [page] = await db.select({ title: pages.title }).from(pages).where(and(eq(pages.organisationId, room.organisationId), eq(pages.id, item.pageId)));
  return page ? { ...item, title: titleOf(page.title) } : item;
}

/** A live item by its address, or null. */
export async function itemBySlug(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">, slug: string): Promise<RoomItemRow | null> {
  const [row] = await db.select().from(roomItems).where(and(eq(roomItems.roomId, room.id), eq(roomItems.organisationId, room.organisationId), eq(roomItems.slug, slug), isNull(roomItems.removedAt)));
  return namedNow(db, room, row ?? null);
}

/** A live item by its id, in this room, or null. */
export async function itemById(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">, itemId: string): Promise<RoomItemRow | null> {
  const [row] = await db.select().from(roomItems).where(and(eq(roomItems.roomId, room.id), eq(roomItems.organisationId, room.organisationId), eq(roomItems.id, itemId), isNull(roomItems.removedAt)));
  return namedNow(db, room, row ?? null);
}

/**
 * The items published again since this invitee last read the room (design §11.8: visitors see
 * "updated"). Someone who has never been seen has nothing to compare with, so nothing is marked.
 *
 * In a room that keeps up (0091) nothing is published version by version, so an item is updated when the newest
 * saved version of its page that may leave was saved after they were last seen (and the item was already there then:
 * a page that has appeared since is new, not updated).
 */
export async function updatedSince(db: DbOrTx, itemIds: string[], lastSeenAt: Date | null): Promise<Set<string>> {
  if (!lastSeenAt || !itemIds.length) return new Set();
  const rows = await db
    .selectDistinct({ id: roomPublications.itemId })
    .from(roomPublications)
    .where(and(inArray(roomPublications.itemId, itemIds), eq(roomPublications.action, "published"), gt(roomPublications.publishedAt, lastSeenAt)));
  const kept = (await db.execute(sql`
    SELECT i.id FROM room_items i
      JOIN rooms r ON r.organisation_id = i.organisation_id AND r.id = i.room_id AND r.keeps_up
     WHERE i.id IN (${sql.join(itemIds.map((id) => sql`${id}`), sql`, `)}) AND i.page_id IS NOT NULL AND i.removed_at IS NULL AND i.added_at <= ${lastSeenAt.toISOString()}::timestamptz
       AND (SELECT v.created_at FROM versions v
             WHERE v.organisation_id = i.organisation_id AND v.page_id = i.page_id AND v.purged_at IS NULL AND NOT v.credential_flagged AND (v.markdown IS NOT NULL OR v.blob_hash IS NOT NULL)
             ORDER BY v.number DESC LIMIT 1) > ${lastSeenAt.toISOString()}::timestamptz`)) as unknown as Array<{ id: string }>;
  return new Set([...rows.map((r) => r.id), ...kept.map((r) => r.id)]);
}

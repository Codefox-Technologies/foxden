/**
 * Where moving a page, the trash's final removal and a purge meet shares and rooms (design §8.4, §11).
 * Each is called at the point the spec puts it. Shares fill them, and rooms' pins sit
 * beside them: a room item pins its open cut and its locked cut, a move or a purge
 * withdraws it, and the trash keeps a page a live item pins.
 */
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { roomItems, rooms, shares, users, versions } from "@/lib/db/schema";
import { imagesShownIn } from "@/lib/files/upload";
import { liveShare } from "@/lib/shares/share";

/** A share or share link on a page, as the mover is shown it before confirming (§8.1). */
export interface PageShare {
  pageId: string;
  /** Who it reaches: a person's name or address, or "Anyone with the link". */
  label: string;
  kind: "person" | "link" | "room";
}

/** Every live share and share link on these pages (§8.1: the mover sees the list before a move revokes them). */
export async function sharesOn(db: DbOrTx, pageIds: string[]): Promise<PageShare[]> {
  if (!pageIds.length) return [];
  const rows = await db
    .select({ pageId: shares.pageId, kind: shares.kind, email: shares.email, label: shares.label, name: users.name })
    .from(shares)
    .leftJoin(users, and(eq(users.organisationId, shares.organisationId), eq(users.id, shares.userId)))
    .where(and(inArray(shares.pageId, pageIds), liveShare()))
    .orderBy(shares.createdAt);
  const out: PageShare[] = rows.map((r) => ({
    pageId: r.pageId,
    kind: r.kind === "link" ? "link" : "person",
    label: r.kind === "member" ? (r.name ?? "A colleague") : r.kind === "email" ? r.email! : r.label ? `Anyone with the link (${r.label})` : "Anyone with the link",
  }));
  for (const r of await roomPins(db, pageIds)) out.push({ pageId: r.pageId, kind: "room", label: `The room "${r.room}" (withdrawn from it)` });
  return out;
}

/** The live room items that pin a version of these pages, as their open or their locked cut. */
async function roomPins(db: DbOrTx, pageIds: string[]): Promise<Array<{ itemId: string; pageId: string; room: string }>> {
  const rows = await db
    .select({ itemId: roomItems.id, pageId: roomItems.pageId, lockedPageId: roomItems.lockedPageId, room: rooms.name })
    .from(roomItems)
    .innerJoin(rooms, and(eq(rooms.organisationId, roomItems.organisationId), eq(rooms.id, roomItems.roomId)))
    .where(and(or(inArray(roomItems.pageId, pageIds), inArray(roomItems.lockedPageId, pageIds)), isNull(roomItems.removedAt), isNull(roomItems.withdrawnAt)))
    .orderBy(roomItems.addedAt);
  return rows.flatMap((r) => [r.pageId, r.lockedPageId].filter((p): p is string => !!p && pageIds.includes(p)).map((pageId) => ({ itemId: r.itemId, pageId, room: r.room })));
}

/**
 * §8.1: moving a page revokes every share and share link on it, in the move's transaction. The move's own
 * audit row names who moved it; each share says it was the move.
 */
export async function revokeShares(tx: Tx, pageIds: string[]): Promise<void> {
  if (!pageIds.length) return;
  await tx.update(shares).set({ revokedAt: sql`now()`, revokedWhy: "moved" }).where(and(inArray(shares.pageId, pageIds), isNull(shares.revokedAt)));
  // §11.1: a room shows its own space's pages (and its sources'); a page moved away is withdrawn from every room that shows it.
  const items = [...new Set((await roomPins(tx, pageIds)).map((r) => r.itemId))];
  if (items.length) await tx.update(roomItems).set({ withdrawnAt: sql`now()`, withdrawnWhy: "moved" }).where(and(inArray(roomItems.id, items), isNull(roomItems.withdrawnAt)));
}

/** §7.1: the pages among these that a live share (and, with rooms, a room) pins a version of, which the trash keeps past its 30 days. */
export async function pinnedPages(db: DbOrTx, pageIds: string[]): Promise<string[]> {
  if (!pageIds.length) return [];
  const rows = await db.selectDistinct({ pageId: shares.pageId }).from(shares).where(and(inArray(shares.pageId, pageIds), liveShare()));
  return [...new Set([...rows.map((r) => r.pageId), ...(await roomPins(db, pageIds)).map((r) => r.pageId)])];
}

/** What a purge removed (§5.3): the page's versions it rewrote or emptied, and a doc's images it took, by hash. */
export interface Purged {
  organisationId: string;
  pageId: string;
  versions: number[];
  images: string[];
}

/**
 * §5.3, §11.8: a share pinned to what a purge removed is withdrawn at once, in the purge's transaction,
 * and reads "withdrawn" from then on; its view log stays. That is a share pinned to a purged version, a
 * link following the latest when the latest was purged, and a share whose version shows a purged image.
 * A room item whose open or locked cut pins what the purge removed is withdrawn the same way.
 * Called by both purges (lib/write/purge.ts, lib/files/purge.ts).
 */
export async function withdrawPurged(tx: Tx, purged: Purged): Promise<void> {
  if (!purged.versions.length && !purged.images.length) return;
  await withdrawPurgedFromRooms(tx, purged);
  const live = await tx
    .select({ id: shares.id, versionId: shares.versionId, followsLatest: shares.followsLatest })
    .from(shares)
    .where(and(eq(shares.organisationId, purged.organisationId), eq(shares.pageId, purged.pageId), isNull(shares.revokedAt), isNull(shares.withdrawnAt)));
  if (!live.length) return;
  const all = await tx
    .select({ id: versions.id, number: versions.number, markdown: versions.markdown })
    .from(versions)
    .where(and(eq(versions.organisationId, purged.organisationId), eq(versions.pageId, purged.pageId)))
    .orderBy(desc(versions.number));
  const latest = all[0];
  const touched = (v: (typeof all)[number] | undefined) =>
    !!v && (purged.versions.includes(v.number) || (purged.images.length > 0 && v.markdown !== null && purged.images.some((h) => imagesShownIn(v.markdown!).has(h))));
  const doomed = live.filter((s) => touched(s.followsLatest ? latest : all.find((v) => v.id === s.versionId))).map((s) => s.id);
  if (doomed.length) await tx.update(shares).set({ withdrawnAt: sql`now()` }).where(and(inArray(shares.id, doomed), isNull(shares.withdrawnAt)));
}

/** §5.3, §11.8: a room item whose open or locked cut shows what a purge removed reads "withdrawn" from then on. */
async function withdrawPurgedFromRooms(tx: Tx, purged: Purged): Promise<void> {
  const items = await tx
    .select({ id: roomItems.id, pageId: roomItems.pageId, versionId: roomItems.versionId, lockedPageId: roomItems.lockedPageId, lockedVersionId: roomItems.lockedVersionId })
    .from(roomItems)
    .where(and(eq(roomItems.organisationId, purged.organisationId), or(eq(roomItems.pageId, purged.pageId), eq(roomItems.lockedPageId, purged.pageId)), isNull(roomItems.removedAt), isNull(roomItems.withdrawnAt)));
  if (!items.length) return;
  const all = await tx
    .select({ id: versions.id, number: versions.number, markdown: versions.markdown })
    .from(versions)
    .where(and(eq(versions.organisationId, purged.organisationId), eq(versions.pageId, purged.pageId)));
  const touched = (versionId: string | null) => {
    const v = all.find((x) => x.id === versionId);
    return !!v && (purged.versions.includes(v.number) || (purged.images.length > 0 && v.markdown !== null && purged.images.some((h) => imagesShownIn(v.markdown!).has(h))));
  };
  const doomed = items.filter((i) => (i.pageId === purged.pageId && touched(i.versionId)) || (i.lockedPageId === purged.pageId && touched(i.lockedVersionId))).map((i) => i.id);
  if (doomed.length) await tx.update(roomItems).set({ withdrawnAt: sql`now()`, withdrawnWhy: "purged" }).where(and(inArray(roomItems.id, doomed), isNull(roomItems.withdrawnAt)));
}

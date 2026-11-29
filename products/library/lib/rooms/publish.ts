/**
 * Publishing a new version to a room (design §11.8): a deliberate act, never automatic, because what a
 * client saw is a record. A page saved again after it went into a room changes nothing there until its
 * owner publishes the new version; then visitors see "updated" on the item, and each visit keeps the
 * version it saw (phase 2's visits). Every publication is kept (`room_publications`).
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { pages, roomItems, roomPublications, users, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { queueFennecSent } from "@/lib/integrations/fennec/sent";
import { emitSignedOff } from "@/lib/suite-events/signed-off";
import type { Viewer } from "@/lib/spaces/access";
import { checkCut, managedItem } from "./items";
import { anotherPartys } from "./keeps-up";
import { recordRoom, roomIsOut, RoomRefusal } from "./rooms";

export interface Publish {
  /** The open cut's version to show. */
  version: number | "latest";
  /** The locked cut: a page and its version, null to have none, or undefined to leave it as it is. */
  locked?: { pageId: string; version: number | "latest" } | null;
}

/** Publishes a version of an item's cuts; the same versions again is refused as nothing to publish. */
export async function publishVersion(db: Db, viewer: Viewer, itemId: string, input: Publish): Promise<{ version: number; lockedVersion: number | null }> {
  const { room, item } = await managedItem(db, viewer, itemId);
  // A reference stays pinned to what it was added with (0041): another version is another reference.
  if (!item.pageId) throw new RoomRefusal("A document from another product stays pinned to the version it was added with. To show another version, take it out and add it again.");
  const open = await checkCut(db, viewer, room, item.pageId, input.version);
  const locked = input.locked === undefined ? (item.lockedPageId ? { pageId: item.lockedPageId, versionId: item.lockedVersionId, number: null as number | null } : null) : input.locked ? await checkCut(db, viewer, room, input.locked.pageId, input.locked.version) : null;
  // A locked cut left as it is was checked when it was set, perhaps before one party's pages were kept to that party's
  // own rooms: publishing again does not carry another party's page along unasked.
  if (input.locked === undefined && item.lockedPageId) {
    const [kept] = await db.select({ spaceId: pages.spaceId, title: pages.title }).from(pages).where(and(eq(pages.organisationId, room.organisationId), eq(pages.id, item.lockedPageId)));
    if (kept && (await anotherPartys(db, room, kept.spaceId))) throw new RoomRefusal(`What this item shows while it is locked, ${kept.title}, is in another party's space: it cannot go in another party's room. Choose another page to show while it is locked, or none.`);
  }
  if (locked && locked.pageId === item.pageId) throw new RoomRefusal("What the room shows while an item is locked is another page than the item itself: the version shown until its gate opens.");
  const sameOpen = open.versionId === item.versionId;
  const sameLocked = (locked?.versionId ?? null) === item.lockedVersionId && (locked?.pageId ?? null) === item.lockedPageId;
  if (sameOpen && sameLocked) throw new RoomRefusal("The room already shows these versions.");
  const lockedNumber = locked?.versionId ? (locked.number ?? (await numberOf(db, locked.versionId))) : null;
  await db.transaction(async (tx) => {
    await tx.update(roomItems).set({ versionId: open.versionId, lockedPageId: locked?.pageId ?? null, lockedVersionId: locked?.versionId ?? null }).where(and(eq(roomItems.id, item.id), isNull(roomItems.removedAt)));
    // A room that is not out (held, 0068, or a draft) publishes nothing yet: the version is only chosen, and publishing the room sends it.
    if (!roomIsOut(room)) return void (await recordRoom(tx, viewer, "room.item_version_set", room.id, { itemId: item.id, version: open.number, lockedPageId: locked?.pageId ?? null, lockedVersion: lockedNumber }));
    await tx.insert(roomPublications).values({ id: newId("rpb"), organisationId: room.organisationId, roomId: room.id, itemId: item.id, action: "published", version: open.number, lockedVersion: lockedNumber, publishedBy: viewer.id });
    if (!sameOpen) await queueFennecSent(tx, { room, itemId: item.id, versionId: open.versionId, by: viewer.id });
    if (!sameOpen) await emitSignedOff(tx, { organisationId: room.organisationId, pageId: item.pageId!, version: open.number, how: "room", roomId: room.id });
    await recordRoom(tx, viewer, "room.published", room.id, { itemId: item.id, version: open.number, lockedPageId: locked?.pageId ?? null, lockedVersion: lockedNumber });
  });
  return { version: open.number, lockedVersion: lockedNumber };
}

async function numberOf(db: DbOrTx, versionId: string): Promise<number | null> {
  const [v] = await db.select({ number: versions.number }).from(versions).where(eq(versions.id, versionId));
  return v?.number ?? null;
}

export interface PublicationRow {
  itemId: string;
  action: "added" | "published" | "removed";
  version: number | null;
  lockedVersion: number | null;
  by: string;
  at: Date;
}

/** Each item's publications, newest first. */
export async function publicationsOf(db: DbOrTx, organisationId: string, itemIds: string[]): Promise<Map<string, PublicationRow[]>> {
  const out = new Map<string, PublicationRow[]>();
  if (!itemIds.length) return out;
  const rows = await db
    .select({ itemId: roomPublications.itemId, action: roomPublications.action, version: roomPublications.version, lockedVersion: roomPublications.lockedVersion, by: users.name, at: roomPublications.publishedAt })
    .from(roomPublications)
    .innerJoin(users, and(eq(users.organisationId, roomPublications.organisationId), eq(users.id, roomPublications.publishedBy)))
    .where(and(eq(roomPublications.organisationId, organisationId), inArray(roomPublications.itemId, itemIds)))
    .orderBy(desc(roomPublications.publishedAt));
  for (const r of rows) out.set(r.itemId, [...(out.get(r.itemId) ?? []), r]);
  return out;
}

/** The newest version of each of these pages, so the owner sees when a page has moved on from what the room shows. */
export async function latestVersions(db: DbOrTx, organisationId: string, pageIds: string[]): Promise<Map<string, { id: string; number: number }>> {
  const out = new Map<string, { id: string; number: number }>();
  if (!pageIds.length) return out;
  const rows = await db
    .selectDistinctOn([versions.pageId], { pageId: versions.pageId, id: versions.id, number: versions.number })
    .from(versions)
    .where(and(eq(versions.organisationId, organisationId), inArray(versions.pageId, pageIds)))
    .orderBy(versions.pageId, desc(versions.number));
  for (const r of rows) out.set(r.pageId, { id: r.id, number: r.number });
  return out;
}

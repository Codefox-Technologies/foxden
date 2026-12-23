/**
 * A room's items (design §11.1): each a page from the room's space (or a space whose managers let rooms
 * show its pages), pinned to a version, never a copy. Adding one publishes it; changing what version a
 * cut shows is a deliberate act of its own (./publish.ts). Only the room's owner and its space's managers
 * change items, and only with a page they can read.
 *
 * A version that may not leave (§16.4: flagged, not scanned, purged, in the trash) cannot be put in a
 * room, for the same reasons it cannot be shared, and neither can a page marked internal or confidential (0059).
 *
 * In a held room (0068, ./prepare.ts) nothing is published yet: an item goes in, moves and comes out with no
 * publication, no sent record and nothing told to Fennec, all of which its publishing writes at once.
 */
import { and, desc, eq, inArray, isNotNull, isNull, max, ne, sql } from "drizzle-orm";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { pages, roomItems, roomPublications, rooms, versionCuts, versions, type PageKind } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { queueFennecSent } from "@/lib/integrations/fennec/sent";
import { emitSignedOff } from "@/lib/suite-events/signed-off";
import { deliverable, REFUSED_SHARE_WORDS, type NotDelivered } from "@/lib/outsiders/deliver";
import { RENDITION_FORMATS } from "@/lib/import/renditions";
import { getPage } from "@/lib/pages/queries";
import { getSpace, type Viewer } from "@/lib/spaces/access";
import { forOneParty } from "@/lib/spaces/types";
import { possessive } from "./possessive";
import { parseAliases, slugFor, SLUG, validDownloadAlias } from "./aliases";
import { keptFromRooms } from "@/lib/pages/classification";
import { referenceOf, type RoomItemRow } from "./deliver";
import { anotherPartys, newestThatMayLeave } from "./keeps-up";
import { accessOf, roomChoices, presetOf, recordRoom, requireRoomManager, roomIsOut, RoomRefusal, sourceSpaceIds, type RoomRow } from "./rooms";

/** Why a version cannot go into a room, in the words the owner reads (the share's, with a room's noun). */
function refusedForRoom(why: NotDelivered["why"]): string {
  return REFUSED_SHARE_WORDS[why].replace("cannot be shared", "cannot go in a room").replace("is not shared", "cannot go in a room").replace("nothing in it to share", "nothing in it to show");
}

/** The version of a page with this number, or the latest; null for none. */
export async function versionOf(db: DbOrTx, organisationId: string, pageId: string, number: number | "latest"): Promise<{ id: string; number: number } | null> {
  const [v] = await db
    .select({ id: versions.id, number: versions.number })
    .from(versions)
    .where(and(eq(versions.organisationId, organisationId), eq(versions.pageId, pageId), number === "latest" ? undefined : eq(versions.number, number)))
    .orderBy(desc(versions.number))
    .limit(1);
  return v ?? null;
}

/**
 * A cut the viewer may put in this room: a page they can read, in a source space that is not archived and not
 * another party's, not internal, its version one that may leave. Every way a page reaches a room asks here, for the
 * cut shown while an item is locked as for the item itself: one page added from its own menu, several from the
 * picker, a version published again, a prepared room, an MCP tool.
 */
/**
 * A document's title as people read it: a file's without its extension, with what kind of file it is said apart
 * ("PDF", "Word"). Every way into a room names a file so (readiness L30: the picker added "RC Deck.pdf" where Share
 * documents said "RC Deck").
 */
export function cleanTitle(page: { title: string; kind: PageKind | string }): { title: string; format: string | null } {
  const dot = page.kind === "file" ? page.title.match(/^(.*\S)\.([A-Za-z0-9]{2,5})$/) : null;
  if (!dot) return { title: page.title, format: null };
  const ext = dot[2]!.toLowerCase();
  return { title: dot[1]!, format: RENDITION_FORMATS[ext] ?? ext.toUpperCase() };
}

async function checkCut(db: DbOrTx, viewer: Viewer, room: RoomRow, pageId: string, number: number | "latest"): Promise<{ pageId: string; title: string; kind: string; versionId: string; number: number }> {
  const page = await getPage(db, viewer, pageId);
  if (!page || page.trashedAt) throw new RoomRefusal(page?.trashedAt ? refusedForRoom("trashed") : refusedForRoom("no-page"));
  // 0094: an archived space is read by its address and offered nowhere; nothing new is shown from it.
  if (page.space.archivedAt) throw new RoomRefusal(`${page.title} is in ${page.space.name}, which is archived, so it cannot be added to a room until the space is restored.`);
  // A space for one party holds that party's pages: they go in its own rooms and no other's (G6).
  if (await anotherPartys(db, room, page.spaceId)) throw new RoomRefusal(`${page.title} is in ${possessive(page.space.name)} space, so it is for ${page.space.name}: it cannot go in another party's room.`);
  if (!(await sourceSpaceIds(db, room)).has(page.spaceId))
    throw new RoomRefusal("This room shows pages from its own space, and from spaces whose managers let rooms show their pages. This page's space does not.");
  const [marked] = await db.select({ audience: pages.audience, confidential: pages.confidential }).from(pages).where(eq(pages.id, page.id));
  if (marked && keptFromRooms(marked))
    throw new RoomRefusal(`This page is marked ${marked.audience === "internal" ? "internal" : "confidential"}, so it cannot go in a room. Its editors can change how it is marked in the page's info.`);
  const v = await versionOf(db, viewer.organisationId, page.id, number);
  if (!v) throw new RoomRefusal(page.kind === "doc" ? "This page has no saved version yet. Save a version of it first." : refusedForRoom("no-version"));
  const d = await deliverable(db, { organisationId: viewer.organisationId, pageId: page.id }, { versionId: v.id });
  if (!d.ok) throw new RoomRefusal(refusedForRoom(d.why));
  return { pageId: page.id, title: page.title, kind: page.kind, versionId: v.id, number: v.number };
}

async function uniqueSlug(tx: DbOrTx, roomId: string, base: string, except?: string): Promise<string> {
  const taken = new Set(
    (await tx.select({ slug: roomItems.slug, aliases: roomItems.aliases }).from(roomItems).where(and(eq(roomItems.roomId, roomId), isNull(roomItems.removedAt), except ? ne(roomItems.id, except) : undefined))).flatMap((r) => [r.slug, ...r.aliases]),
  );
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const s = `${base.slice(0, 74)}-${n}`;
    if (!taken.has(s)) return s;
  }
}

/** Locks the room's row for the rest of the transaction, so two changes to its items' names cannot race. */
const lockRoom = (tx: Tx, roomId: string) => tx.execute(sql`SELECT 1 FROM rooms WHERE id = ${roomId} FOR UPDATE`);

export interface NewItem {
  pageId: string;
  version: number | "latest";
  title?: string | null;
  summary?: string | null;
  gated?: boolean;
  lockedPageId?: string | null;
  lockedVersion?: number | "latest" | null;
  isHome?: boolean;
}

/** The document dialog adds only to the audience and version policy the sender reviewed. */
export async function addFromPage(db: Db, viewer: Viewer, roomId: string, input: NewItem, review: string) {
  const { status } = await insertItem(db, viewer, roomId, input, review);
  return status!;
}

async function checkReview(tx: Tx, viewer: Viewer, roomId: string, input: NewItem, review: string) {
  const { room, space } = await requireRoomManager(tx, viewer, roomId);
  const [current] = await roomChoices(tx, viewer.organisationId, [{
    id: room.id, name: room.name, space: space.name, out: roomIsOut(room), expiresAt: room.expiresAt,
    access: accessOf(room), allowedDomains: room.allowedDomains, keepsUp: !!room.keepsUp,
  }]);
  if (!current || current.review !== review) throw new RoomRefusal("The room changed. Reopen Add to a room to review who can see this page.");
  if (current.keepsUp) {
    const shown = await newestThatMayLeave(tx, { organisationId: viewer.organisationId, pageId: input.pageId });
    if (!shown.ok || shown.version.number !== input.version) throw new RoomRefusal("The version this room can show changed. Reopen Add to a room to review it.");
  }
  return current.status;
}

/**
 * Adds a page to a room, pinned to a version, and publishes it. Its controls start from the room's
 * preset. A version a generator marked as the open cut, naming the page of the other (WS3's
 * `version_cuts`), is added gated with that page's latest version as its locked cut unless the caller
 * says otherwise.
 */
export async function addItem(db: Db, viewer: Viewer, roomId: string, input: NewItem): Promise<string> {
  const { id } = await insertItem(db, viewer, roomId, input);
  return id;
}

async function insertItem(db: Db, viewer: Viewer, roomId: string, input: NewItem, review?: string) {
  const { room } = await requireRoomManager(db, viewer, roomId);
  const open = await checkCut(db, viewer, room, input.pageId, input.version);
  let lockedPageId = input.lockedPageId ?? null;
  let gated = input.gated ?? false;
  if (input.lockedPageId === undefined && input.gated === undefined) {
    const [cut] = await db.select().from(versionCuts).where(eq(versionCuts.versionId, open.versionId));
    if (cut?.cut === "open" && cut.otherCutPageId) {
      lockedPageId = cut.otherCutPageId;
      gated = true;
    }
  }
  const locked = lockedPageId ? await checkCut(db, viewer, room, lockedPageId, input.lockedVersion ?? "latest") : null;
  const title = (input.title?.replace(/\s+/g, " ").trim() || cleanTitle(open).title).slice(0, 200);
  const summary = input.summary?.trim() || null;
  if (summary && summary.length > 600) throw new RoomRefusal("A summary is at most 600 characters.");
  const preset = await presetOf(db, viewer.organisationId, room.preset);
  const id = newId("rit");
  return db.transaction(async (tx) => {
    await lockRoom(tx, room.id);
    const status = review === undefined ? undefined : await checkReview(tx, viewer, room.id, input, review);
    const [last] = await tx.select({ n: max(roomItems.position) }).from(roomItems).where(eq(roomItems.roomId, room.id));
    if (input.isHome) await tx.update(roomItems).set({ isHome: false }).where(and(eq(roomItems.roomId, room.id), isNull(roomItems.removedAt), eq(roomItems.isHome, true)));
    await tx.insert(roomItems).values({
      id,
      organisationId: room.organisationId,
      roomId: room.id,
      position: (last?.n ?? 0) + 1,
      pageId: open.pageId,
      versionId: open.versionId,
      lockedPageId: locked?.pageId ?? null,
      lockedVersionId: locked?.versionId ?? null,
      gated,
      isHome: input.isHome ?? false,
      slug: await uniqueSlug(tx, room.id, slugFor(title)),
      title,
      summary,
      downloads: preset.downloads,
      watermark: preset.watermark,
      print: preset.print,
      addedBy: viewer.id,
    });
    await published(tx, viewer, room, { itemId: id, pageId: open.pageId, versionId: open.versionId, version: open.number, lockedPageId: locked?.pageId ?? null, lockedVersion: locked?.number ?? null });
    return { id, status };
  });
}

/**
 * An item going in, as the sent record reads it (lib/history/sent.ts): its `added` publication, Fennec told, and its
 * audit row, which keeps the locked cut's page. In a held room (0068) only the audit row, under another name so it
 * is never read as sent: publishing the room writes the rest (`publishPreparedRoom`).
 */
export async function published(
  tx: DbOrTx,
  viewer: Viewer,
  room: RoomRow,
  at: { itemId: string; pageId: string; versionId: string; version: number; lockedPageId: string | null; lockedVersion: number | null },
): Promise<void> {
  const detail = { itemId: at.itemId, pageId: at.pageId, version: at.version, lockedPageId: at.lockedPageId, lockedVersion: at.lockedVersion };
  // A room that is not out (held, or a draft nobody has published) publishes nothing and tells Fennec nothing:
  // publishing the room does (`publishPreparedRoom`, `releaseDraftItems`). Asked of the row as it stands now.
  const [now] = await tx.select({ held: rooms.held, publishedAt: rooms.publishedAt, opensOnPublish: rooms.opensOnPublish }).from(rooms).where(eq(rooms.id, room.id));
  if (!roomIsOut(now ?? room)) return void (await recordRoom(tx, viewer, "room.item_prepared", room.id, detail));
  await tx.insert(roomPublications).values({ id: newId("rpb"), organisationId: room.organisationId, roomId: room.id, itemId: at.itemId, action: "added", version: at.version, lockedVersion: at.lockedVersion, publishedBy: viewer.id });
  await queueFennecSent(tx, { room, itemId: at.itemId, versionId: at.versionId, by: viewer.id });
  await emitSignedOff(tx, { organisationId: room.organisationId, pageId: at.pageId, version: at.version, how: "room", roomId: room.id });
  await recordRoom(tx, viewer, "room.item_added", room.id, detail);
}

/**
 * A draft going out (`publishRoom`, in its transaction, the room's row held): each live item the room may serve gets
 * the `added` publication it did not get while the room was a draft, and Fennec is told of a deal room's. An item
 * with a publication already (a document from another product) and one the room cannot serve now are passed over.
 * `room` is the room as it is being published. Answers how many were published.
 */
export async function releaseDraftItems(tx: Tx, viewer: Viewer, room: RoomRow): Promise<number> {
  const items = await tx.select().from(roomItems).where(and(eq(roomItems.organisationId, room.organisationId), eq(roomItems.roomId, room.id), isNull(roomItems.removedAt), isNull(roomItems.withdrawnAt))).orderBy(roomItems.position);
  const has = new Set((await tx.select({ itemId: roomPublications.itemId }).from(roomPublications).where(and(eq(roomPublications.roomId, room.id), eq(roomPublications.action, "added")))).map((p) => p.itemId));
  const numberOf = async (versionId: string | null) => (versionId ? ((await tx.select({ number: versions.number }).from(versions).where(eq(versions.id, versionId)))[0]?.number ?? null) : null);
  let done = 0;
  for (const item of items) {
    if (has.has(item.id) || !item.pageId || !item.versionId) continue;
    if (!(await deliverable(tx, { organisationId: room.organisationId, pageId: item.pageId }, { versionId: item.versionId })).ok) continue;
    const version = await numberOf(item.versionId);
    if (version === null) continue;
    const byView = item.byKeepingUp === true;
    await tx.insert(roomPublications).values({ id: newId("rpb"), organisationId: room.organisationId, roomId: room.id, itemId: item.id, action: "added", version, lockedVersion: await numberOf(item.lockedVersionId), publishedBy: viewer.id, byKeepingUp: byView ? true : null });
    await queueFennecSent(tx, { room, itemId: item.id, versionId: item.versionId, by: byView ? null : viewer.id });
    await emitSignedOff(tx, { organisationId: room.organisationId, pageId: item.pageId, version, how: "room", roomId: room.id });
    done++;
  }
  return done;
}

/** One page for `addItems`: its version a number, the latest, or the latest named one (else the latest). */
export interface ItemPick {
  pageId: string;
  version: number | "latest" | "named";
  title?: string | null;
  /** Goes in shut for everyone (gated, with no step said yet), so a page meant to open after a step is never open in between: `setItemOpens` then names its step. */
  gated?: boolean;
}

/** The newest named version of a page, else its newest: what a room pins by default (§6.4). */
export async function namedOrLatest(db: DbOrTx, organisationId: string, pageId: string): Promise<number | "latest"> {
  const [named] = await db.select({ number: versions.number }).from(versions).where(and(eq(versions.organisationId, organisationId), eq(versions.pageId, pageId), isNotNull(versions.name))).orderBy(desc(versions.number)).limit(1);
  return named?.number ?? "latest";
}

/** Whether a page's space is another party's (a space whose type is for one party, not the room's own): its pages are that party's, never another's room's (G6). */
export async function anotherParty(db: DbOrTx, viewer: Viewer, room: Pick<RoomRow, "spaceId">, spaceId: string): Promise<string | null> {
  if (spaceId === room.spaceId) return null;
  const space = await getSpace(db, viewer, { id: spaceId });
  return space && forOneParty(space) ? space.name : null;
}

/**
 * Adds several pages to a room at once (the builder's picker, rooms redesign §1), in the order given, each
 * pinned and published, in one transaction: every page is checked first (`checkCut`), and one refusal adds none. Answers the new items' ids, for the toast's Undo (`removeItems`).
 */
export async function addItems(db: Db, viewer: Viewer, roomId: string, picks: readonly ItemPick[]): Promise<string[]> {
  if (!picks.length) throw new RoomRefusal("Choose at least one page.");
  if (picks.length > 50) throw new RoomRefusal("Add at most 50 pages at once.");
  const { room } = await requireRoomManager(db, viewer, roomId);
  const checked: Array<{ open: Awaited<ReturnType<typeof checkCut>>; locked: Awaited<ReturnType<typeof checkCut>> | null; gated: boolean; title: string }> = [];
  for (const pick of picks) {
    const open = await checkCut(db, viewer, room, pick.pageId, pick.version === "named" ? await namedOrLatest(db, viewer.organisationId, pick.pageId) : pick.version);
    const [cut] = await db.select().from(versionCuts).where(eq(versionCuts.versionId, open.versionId));
    const locked = cut?.cut === "open" && cut.otherCutPageId ? await checkCut(db, viewer, room, cut.otherCutPageId, "latest") : null;
    checked.push({ open, locked, gated: !!locked || pick.gated === true, title: (pick.title?.replace(/\s+/g, " ").trim() || cleanTitle(open).title).slice(0, 200) });
  }
  const preset = await presetOf(db, viewer.organisationId, room.preset);
  const ids: string[] = [];
  await db.transaction(async (tx) => {
    await lockRoom(tx, room.id);
    const [last] = await tx.select({ n: max(roomItems.position) }).from(roomItems).where(eq(roomItems.roomId, room.id));
    let position = last?.n ?? 0;
    for (const c of checked) {
      const id = newId("rit");
      ids.push(id);
      await tx.insert(roomItems).values({
        id,
        organisationId: room.organisationId,
        roomId: room.id,
        position: ++position,
        pageId: c.open.pageId,
        versionId: c.open.versionId,
        lockedPageId: c.locked?.pageId ?? null,
        lockedVersionId: c.locked?.versionId ?? null,
        gated: c.gated,
        isHome: false,
        slug: await uniqueSlug(tx, room.id, slugFor(c.title)),
        title: c.title,
        summary: null,
        downloads: preset.downloads,
        watermark: preset.watermark,
        print: preset.print,
        addedBy: viewer.id,
      });
      await published(tx, viewer, room, { itemId: id, pageId: c.open.pageId, versionId: c.open.versionId, version: c.open.number, lockedPageId: c.locked?.pageId ?? null, lockedVersion: c.locked?.number ?? null });
    }
  });
  return ids;
}

/** Takes several items out at once (the Undo of `addItems`): their rows and publications stay, as `removeItem`'s do. */
export async function removeItems(db: Db, viewer: Viewer, roomId: string, itemIds: readonly string[]): Promise<void> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  await db.transaction(async (tx) => {
    const live = await tx.select({ id: roomItems.id }).from(roomItems).where(and(eq(roomItems.roomId, room.id), isNull(roomItems.removedAt), inArray(roomItems.id, [...itemIds])));
    for (const { id } of live) {
      await tx.update(roomItems).set({ removedAt: new Date(), removedBy: viewer.id, isHome: false }).where(eq(roomItems.id, id));
      if (roomIsOut(room)) await tx.insert(roomPublications).values({ id: newId("rpb"), organisationId: room.organisationId, roomId: room.id, itemId: id, action: "removed", publishedBy: viewer.id });
      await recordRoom(tx, viewer, "room.item_removed", room.id, { itemId: id });
    }
  });
}

/** Puts the room's items in the order given (the builder's sortable list): every live item, each once. */
export async function reorderItems(db: Db, viewer: Viewer, roomId: string, order: readonly string[]): Promise<void> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  await db.transaction(async (tx) => {
    await lockRoom(tx, room.id);
    const live = await tx.select({ id: roomItems.id }).from(roomItems).where(and(eq(roomItems.roomId, room.id), isNull(roomItems.removedAt)));
    const ids = new Set(live.map((r) => r.id));
    if (order.length !== ids.size || new Set(order).size !== order.length || order.some((id) => !ids.has(id))) throw new RoomRefusal("The room's items changed while you were ordering them. Try again.");
    for (const [n, id] of order.entries()) await tx.update(roomItems).set({ position: n + 1 }).where(eq(roomItems.id, id));
    await recordRoom(tx, viewer, "room.items_ordered", room.id, { order });
  });
}

/** An item the viewer may change, in a room they manage. */
async function managedItem(db: DbOrTx, viewer: Viewer, itemId: string): Promise<{ room: RoomRow; item: RoomItemRow }> {
  const [item] = await db.select().from(roomItems).where(and(eq(roomItems.id, itemId), eq(roomItems.organisationId, viewer.organisationId), isNull(roomItems.removedAt)));
  if (!item) throw new RoomRefusal("That item is not in the room any more.");
  const { room } = await requireRoomManager(db, viewer, item.roomId);
  return { room, item };
}

export interface ItemSettings {
  title: string;
  summary: string;
  slug: string;
  aliases: string;
  downloadAlias: string;
  downloadName: string;
  downloads: boolean;
  watermark: boolean;
  print: boolean;
  gated: boolean;
  isHome: boolean;
}

/** An item's names, its controls, whether it is gated and whether it is the home. */
export async function updateItem(db: Db, viewer: Viewer, itemId: string, input: ItemSettings): Promise<void> {
  const { room, item } = await managedItem(db, viewer, itemId);
  const title = input.title.replace(/\s+/g, " ").trim();
  if (!title || title.length > 200) throw new RoomRefusal("An item's title is 1 to 200 characters.");
  const summary = input.summary.trim() || null;
  if (summary && summary.length > 600) throw new RoomRefusal("A summary is at most 600 characters.");
  const slug = input.slug.trim().toLowerCase();
  if (!SLUG.test(slug)) throw new RoomRefusal("An item's address is lowercase words and hyphens, such as working-with-us.");
  const aliases = parseAliases(input.aliases);
  if (!aliases.ok) throw new RoomRefusal(aliases.message);
  if (aliases.aliases.includes(slug)) throw new RoomRefusal("An old address cannot be the item's own address.");
  const downloadAlias = input.downloadAlias.trim() || null;
  if (downloadAlias && !validDownloadAlias(downloadAlias)) throw new RoomRefusal("A download address is a file name such as deck.pdf: letters, digits, dots, hyphens and underscores, and not one of the room's own words (doc, privacy, file).");
  const downloadName = input.downloadName.replace(/[\r\n"\\/]/g, " ").replace(/\s+/g, " ").trim() || null;
  if (input.isHome && referenceOf(item)) throw new RoomRefusal("A document from another product cannot be the room's home: the home is a doc or an interactive page of the room's own.");
  if (downloadName && downloadName.length > 120) throw new RoomRefusal("A download's file name is at most 120 characters.");
  if (downloadAlias && !downloadName) throw new RoomRefusal("Name the file a download is saved as.");
  await db.transaction(async (tx) => {
    await lockRoom(tx, room.id);
    const others = await tx.select({ id: roomItems.id, slug: roomItems.slug, aliases: roomItems.aliases, downloadAlias: roomItems.downloadAlias }).from(roomItems).where(and(eq(roomItems.roomId, room.id), isNull(roomItems.removedAt), ne(roomItems.id, item.id)));
    const names = new Set(others.flatMap((o) => [o.slug, ...o.aliases]));
    if (names.has(slug)) throw new RoomRefusal(`Another item in this room already answers at ${slug}.`);
    const clash = aliases.aliases.find((a) => names.has(a));
    if (clash) throw new RoomRefusal(`Another item in this room already answers at ${clash}.`);
    if (downloadAlias && others.some((o) => o.downloadAlias?.toLowerCase() === downloadAlias.toLowerCase())) throw new RoomRefusal(`Another item in this room already downloads as ${downloadAlias}.`);
    if (input.isHome && !item.isHome) await tx.update(roomItems).set({ isHome: false }).where(and(eq(roomItems.roomId, room.id), isNull(roomItems.removedAt), eq(roomItems.isHome, true)));
    const set = { title, summary, slug, aliases: aliases.aliases, downloadAlias, downloadName, downloads: input.downloads, watermark: input.watermark, print: input.print, gated: input.gated, isHome: input.isHome };
    // An item no longer gated opens after no step (0044); one still gated keeps the step it opens after.
    await tx.update(roomItems).set({ ...set, ...(input.gated ? {} : { opensAfterStepId: null }) }).where(eq(roomItems.id, item.id));
    await recordRoom(tx, viewer, "room.item_changed", room.id, { itemId: item.id, ...set });
  });
}

/** Takes an item out of the room. Its row and publications stay, for the visits that saw it. */
export async function removeItem(db: Db, viewer: Viewer, itemId: string): Promise<void> {
  const { room, item } = await managedItem(db, viewer, itemId);
  await db.transaction(async (tx) => {
    await tx.update(roomItems).set({ removedAt: new Date(), removedBy: viewer.id, isHome: false }).where(eq(roomItems.id, item.id));
    if (roomIsOut(room)) await tx.insert(roomPublications).values({ id: newId("rpb"), organisationId: room.organisationId, roomId: room.id, itemId: item.id, action: "removed", publishedBy: viewer.id });
    await recordRoom(tx, viewer, "room.item_removed", room.id, { itemId: item.id });
  });
}

export { checkCut, lockRoom, managedItem, uniqueSlug };

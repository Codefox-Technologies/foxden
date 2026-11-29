/**
 * What a room's managers do about keeping up (0091):
 * switching it on and off, adding a space or a folder whole, taking one out, choosing when its pages open,
 * ordering the room's content, and what the room's page reads to say where all of it stands. Every function checks
 * who is asking itself (`requireRoomManager`: the room's owner and its space's managers), so a screen and an MCP
 * tool call the same thing.
 *
 * **Adding whole, in a room that does not keep up, is a snapshot**: the pages the space or folder holds at that
 * moment go in as ordinary items, each pinned (its latest named version, else its newest that may leave) and
 * published, and nothing follows the space afterwards. The entry is kept as the record of how they came in, and it
 * starts to follow the space if the room is later switched to keep up. **In a room that keeps up it is a living
 * entry** (./keeps-up.ts decides what it shows at every view).
 *
 * What goes in is only ever what a page added by hand could be: a page of the room's own space or one whose managers
 * let rooms show its pages, never another party's, never one marked internal or confidential, never a version that
 * may not leave. A page that cannot go in is left out and named, and the rest go in.
 */
import { and, asc, eq, inArray, isNull, max } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { pages, roomEntries, roomItems, roomPublications, rooms, spaces } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { deliverable, type NotDelivered } from "@/lib/outsiders/deliver";
import { getPage } from "@/lib/pages/queries";
import { getSpace, listSpaces, NotFoundError, type Viewer } from "@/lib/spaces/access";
import { forOneParty } from "@/lib/spaces/types";
import { cutDelivery, type RoomItemRow } from "./deliver";
import { liveSteps } from "./gate/engine";
import { setItemOpens } from "./gate/manage";
import type { OpensChoice } from "./gate/opens";
import { lockRoom, namedOrLatest, versionOf } from "./items";
import { bringIn, entryPages, keepUp, liveEntries, MAX_ENTRY_PAGES, type BroughtIn, type EntryRow } from "./keeps-up";
import { possessive } from "./possessive";
import { recordRoom, requireRoomManager, roomIsOut, RoomRefusal, sourceSpaceIds, type RoomRow } from "./rooms";

const storedItems = (db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">) =>
  db.select().from(roomItems).where(and(eq(roomItems.organisationId, room.organisationId), eq(roomItems.roomId, room.id), isNull(roomItems.removedAt))).orderBy(asc(roomItems.position));

/**
 * Switches "keeps up with its pages" on or off for a room: its owner's or its space's managers' choice, audited
 * (`room.keeps_up_on`, `room.keeps_up_off`). Answers whether anything changed.
 *
 * - **On**: from the next view, every item shows the newest saved version of its page that may leave, and each whole
 *   space or folder shows the pages in it then. Nothing is published version by version while it is on.
 * - **Off**: every item goes back to the version last published to the room. The list stays as people last saw it:
 *   the room's order becomes the order it had while it kept up, and a page that had left its space or folder is
 *   withdrawn, so it does not come back by being switched off.
 */
export async function setRoomKeepsUp(db: Db, viewer: Viewer, roomId: string, on: boolean): Promise<{ changed: boolean }> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  if ((room.keepsUp === true) === on) return { changed: false };
  await db.transaction(async (tx) => {
    await lockRoom(tx, room.id);
    const entries = await liveEntries(tx, room);
    const stored = await storedItems(tx, room);
    if (on) {
      // Each entry takes the place its first page holds, so the room's order carries over.
      for (const entry of entries) {
        const first = stored.find((r) => r.entryId === entry.id);
        if (first && first.position !== entry.position) await tx.update(roomEntries).set({ position: first.position }).where(eq(roomEntries.id, entry.id));
      }
    } else {
      const now = await keepUp(tx, room, stored);
      const listed = new Set(now.items.map((i) => i.id));
      const whole = new Set(entries.map((e) => e.id));
      const left = (await storedItems(tx, room)).filter((r) => r.entryId && whole.has(r.entryId) && !r.withdrawnAt && !listed.has(r.id));
      for (const entry of now.entries) {
        // Only a page that is no longer in its space or folder is withdrawn: one held back for how it is marked or what its version holds is still decided at every view.
        const held = new Set(entry.pages.map((p) => p.id));
        const gone = left.filter((r) => r.entryId === entry.entry.id && (entry.off !== null || !held.has(r.pageId!))).map((r) => r.id);
        if (gone.length && !entry.cut) await tx.update(roomItems).set({ withdrawnAt: new Date(), withdrawnWhy: "moved", isHome: false }).where(inArray(roomItems.id, gone));
      }
      let position = 0;
      for (const item of now.items) await tx.update(roomItems).set({ position: ++position }).where(eq(roomItems.id, item.id));
    }
    await tx.update(rooms).set({ keepsUp: on ? true : null, updatedAt: new Date() }).where(eq(rooms.id, room.id));
    await recordRoom(tx, viewer, on ? "room.keeps_up_on" : "room.keeps_up_off", room.id, { entries: entries.length, items: stored.length });
  });
  return { changed: true };
}

/** The name the task and an MCP tool may know it by. */
export const setRoomLive = setRoomKeepsUp;

/** A page of a whole space or folder that did not go in, and why, in words its owner reads. */
export interface LeftOut {
  pageId: string;
  title: string;
  why: string;
}

export interface WholeAdded {
  entryId: string;
  /** The space's name, or the folder's title. */
  name: string;
  what: "space" | "folder";
  /** The items made, in order: what Undo takes out with the entry. */
  added: string[];
  /** Pages it holds that were already in the room, so they were not added twice. */
  already: number;
  /** Pages with nothing saved in them yet: left out without a word, as a folder is. */
  empty: number;
  left: LeftOut[];
  /** Whether the room keeps up, so the entry follows the space from here on. */
  keepsUp: boolean;
}

const KEPT_WORDS = { internal: "It is marked internal.", confidential: "It is marked confidential." } as const;

/** Why a page with saved versions has none that may leave, or why its newest is passed over. */
const WHY_WORDS: Record<NotDelivered["why"], string> = {
  "no-page": "Its page has gone.",
  trashed: "It is in the trash.",
  "no-version": "Nothing is saved in it yet.",
  purged: "Its newest version was purged.",
  flagged: "A password or key was found in its newest version.",
  "not-scanned": "Its newest file could not be checked.",
  pending: "Its newest file is still being checked.",
};

async function addWhole(db: Db, viewer: Viewer, roomId: string, at: { spaceId: string; rootPageId: string | null; name: string; what: "space" | "folder" }): Promise<WholeAdded> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  // A space they cannot read is not found, as its pages are not.
  const space = await getSpace(db, viewer, { id: at.spaceId });
  if (!space) throw new NotFoundError("space");
  // 0094: the room's own space archived was refused above; another space's archive holds here.
  if (space.archivedAt) throw new RoomRefusal(`${space.name} is archived, so it cannot be added to a room until it is restored.`);
  if (space.id !== room.spaceId && forOneParty(space)) throw new RoomRefusal(`${possessive(space.name)} pages are for ${space.name}, so they cannot go in this room.`);
  if (!(await sourceSpaceIds(db, room)).has(space.id)) throw new RoomRefusal(`${space.name} does not let rooms show its pages yet. Its managers switch that on in ${possessive(space.name)} settings.`);
  const where = { organisationId: room.organisationId, spaceId: space.id, rootPageId: at.rootPageId };
  if ((await liveEntries(db, room)).some((e) => e.spaceId === where.spaceId && e.rootPageId === where.rootPageId)) throw new RoomRefusal(`${at.name} is already in this room whole.`);
  const read = await entryPages(db, where);
  const held = read.slice(0, MAX_ENTRY_PAGES);
  const inRoom = new Set((await storedItems(db, room)).filter((r) => !r.withdrawnAt).map((r) => r.pageId));
  const picks: BroughtIn[] = [];
  const left: LeftOut[] = [];
  let already = 0;
  let empty = 0;
  for (const p of held) {
    if (inRoom.has(p.id)) already++;
    else if (p.kept) left.push({ pageId: p.id, title: p.title, why: KEPT_WORDS[p.kept] });
    else if (p.latest === null) empty++;
    else if (!p.ok) left.push({ pageId: p.id, title: p.title, why: "No saved version of it may leave: a password or key was found in it, or its file is not checked yet." });
    else picks.push({ pageId: p.id, title: p.title, ...(room.keepsUp ? { versionId: p.ok.id, number: p.ok.number } : await pinFor(db, room, p.id, p.ok)) });
  }
  if (read.length > MAX_ENTRY_PAGES) left.push({ pageId: "", title: `Everything after its first ${MAX_ENTRY_PAGES} pages`, why: `A room shows at most ${MAX_ENTRY_PAGES} pages of one space or folder.` });
  // A room that keeps up may hold an entry with nothing to show yet: it fills as pages are saved. A snapshot of nothing is nothing.
  if (!picks.length && !room.keepsUp) throw new RoomRefusal(already ? `Every page of ${at.name} that can go in a room is already in this one.` : `Nothing in ${at.name} can go in a room yet: its pages have nothing saved, or are marked internal or confidential.`);
  const entryId = newId("rwh");
  let added: string[] = [];
  await db.transaction(async (tx) => {
    await lockRoom(tx, room.id);
    const [lastItem] = await tx.select({ n: max(roomItems.position) }).from(roomItems).where(eq(roomItems.roomId, room.id));
    const [lastEntry] = await tx.select({ n: max(roomEntries.position) }).from(roomEntries).where(eq(roomEntries.roomId, room.id));
    const position = Math.max(lastItem?.n ?? 0, lastEntry?.n ?? 0) + 1;
    const [entry] = await tx.insert(roomEntries).values({ id: entryId, organisationId: room.organisationId, roomId: room.id, spaceId: space.id, rootPageId: at.rootPageId, position, addedBy: viewer.id }).returning();
    // Their adding it is recorded first, so each page's own row follows it.
    await recordRoom(tx, viewer, "room.whole_added", room.id, { entryId, spaceId: space.id, rootPageId: at.rootPageId, pages: picks.length, left: left.length, keepsUp: room.keepsUp === true });
    added = await bringIn(tx, room, entry!, picks, position);
  });
  return { entryId, name: at.name, what: at.what, added, already, empty, left, keepsUp: room.keepsUp === true };
}

/** What a snapshot pins a page to: its latest named version when that may leave, else its newest that may. */
async function pinFor(db: DbOrTx, room: RoomRow, pageId: string, ok: { id: string; number: number }): Promise<{ versionId: string; number: number }> {
  const named = await namedOrLatest(db, room.organisationId, pageId);
  if (named !== "latest" && named !== ok.number) {
    const v = await versionOf(db, room.organisationId, pageId, named);
    if (v && (await deliverable(db, { organisationId: room.organisationId, pageId }, { versionId: v.id })).ok) return { versionId: v.id, number: v.number };
  }
  return { versionId: ok.id, number: ok.number };
}

/**
 * Adds a whole space to a room in one action: the room's own space, or one whose managers let rooms show its pages,
 * that the viewer can read. Never another party's space. See the head of this file for what "whole" means with
 * keeping up off (a snapshot) and on (a living entry).
 */
export async function addSpaceToRoom(db: Db, viewer: Viewer, roomId: string, spaceId: string): Promise<WholeAdded> {
  const space = await getSpace(db, viewer, { id: spaceId });
  if (!space) throw new NotFoundError("space");
  return addWhole(db, viewer, roomId, { spaceId: space.id, rootPageId: null, name: space.name, what: "space" });
}

/** Adds a page and every page under it to a room in one action, under the same rules as `addSpaceToRoom`. */
export async function addFolderToRoom(db: Db, viewer: Viewer, roomId: string, pageId: string): Promise<WholeAdded> {
  const page = await getPage(db, viewer, pageId);
  if (!page || page.trashedAt) throw new NotFoundError("page");
  if (page.templateScope) throw new RoomRefusal("A template does not go in a room. Make a page from it first.");
  return addWhole(db, viewer, roomId, { spaceId: page.spaceId, rootPageId: page.id, name: page.title, what: "folder" });
}

/** An entry the viewer may change, in a room they manage. */
async function managedEntry(db: DbOrTx, viewer: Viewer, entryId: string): Promise<{ room: RoomRow; entry: EntryRow }> {
  const [entry] = await db.select().from(roomEntries).where(and(eq(roomEntries.id, entryId), eq(roomEntries.organisationId, viewer.organisationId), isNull(roomEntries.removedAt)));
  if (!entry) throw new RoomRefusal("That is not in the room any more.");
  const { room } = await requireRoomManager(db, viewer, entry.roomId);
  return { room, entry };
}

/** Takes a whole space or folder out of a room, with every page that came in with it. Their rows and publications stay, as `removeItem`'s do. */
export async function removeEntry(db: Db, viewer: Viewer, entryId: string): Promise<void> {
  const { room, entry } = await managedEntry(db, viewer, entryId);
  await db.transaction(async (tx) => {
    await lockRoom(tx, room.id);
    const live = await tx.select({ id: roomItems.id }).from(roomItems).where(and(eq(roomItems.roomId, room.id), eq(roomItems.entryId, entry.id), isNull(roomItems.removedAt)));
    for (const { id } of live) {
      await tx.update(roomItems).set({ removedAt: new Date(), removedBy: viewer.id, isHome: false }).where(eq(roomItems.id, id));
      if (roomIsOut(room)) await tx.insert(roomPublications).values({ id: newId("rpb"), organisationId: room.organisationId, roomId: room.id, itemId: id, action: "removed", publishedBy: viewer.id });
    }
    await tx.update(roomEntries).set({ removedAt: new Date(), removedBy: viewer.id }).where(eq(roomEntries.id, entry.id));
    await recordRoom(tx, viewer, "room.whole_removed", room.id, { entryId: entry.id, items: live.map((r) => r.id) });
  });
}

/**
 * When a whole space or folder's pages open: every page it has in the room now, and each that appears later. With
 * pages in the room it is `setItemOpens` for the first (which adds an NDA or approval step when the room has none)
 * and the same for the rest; with none yet, only "now" or a step already in Access can be chosen.
 */
export async function setEntryOpens(db: Db, viewer: Viewer, entryId: string, opens: OpensChoice): Promise<{ stepId: string | null; added: string | null }> {
  const { room, entry } = await managedEntry(db, viewer, entryId);
  const mine = await db.select({ id: roomItems.id }).from(roomItems).where(and(eq(roomItems.roomId, room.id), eq(roomItems.entryId, entry.id), isNull(roomItems.removedAt))).orderBy(asc(roomItems.position));
  let done: { stepId: string | null; added: string | null };
  if (mine.length) done = await setItemOpens(db, viewer, mine[0]!.id, opens);
  else if (opens === "now") done = { stepId: null, added: null };
  else if (typeof opens === "string") throw new RoomRefusal("None of its pages are in the room yet. Add the step in Access first, then choose it here.");
  else if (!(await liveSteps(db, room)).some((s) => s.id === opens.stepId)) throw new RoomRefusal("That step is not in the gate any more.");
  else done = { stepId: opens.stepId, added: null };
  await db.transaction(async (tx) => {
    // The room's row is held, as `keepUp` holds it to bring a page in: a page arriving just now either went in before
    // this (and is among the entry's items read here, under the lock, and takes the step with them) or goes in after
    // it (and reads the entry as this leaves it). Never in between, open.
    await lockRoom(tx, room.id);
    const set = { gated: !!done.stepId, opensAfterStepId: done.stepId };
    await tx.update(roomEntries).set(set).where(eq(roomEntries.id, entry.id));
    const now = await tx.update(roomItems).set(set).where(and(eq(roomItems.roomId, room.id), eq(roomItems.entryId, entry.id), isNull(roomItems.removedAt))).returning({ id: roomItems.id });
    await recordRoom(tx, viewer, "room.whole_opens", room.id, { entryId: entry.id, opens: typeof opens === "string" ? opens : "step", stepId: done.stepId, items: now.length, was: { gated: entry.gated, stepId: entry.opensAfterStepId } });
  });
  return done;
}

/**
 * Puts a room that keeps up in the order given: every page added by itself and every whole space or folder, each
 * once, by id. An entry's pages stay together at its place, in the tree's order. (A room that does not keep up is
 * ordered item by item, `reorderItems`.)
 */
export async function reorderContent(db: Db, viewer: Viewer, roomId: string, order: readonly string[]): Promise<void> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  await db.transaction(async (tx) => {
    await lockRoom(tx, room.id);
    const entries = await liveEntries(tx, room);
    const whole = new Set(entries.map((e) => e.id));
    const stored = await storedItems(tx, room);
    const alone = stored.filter((r) => !r.entryId || !whole.has(r.entryId));
    const ids = new Set([...alone.map((r) => r.id), ...whole]);
    if (order.length !== ids.size || new Set(order).size !== order.length || order.some((id) => !ids.has(id))) throw new RoomRefusal("The room's content changed while you were ordering it. Try again.");
    let n = 0;
    for (const id of order) {
      if (!whole.has(id)) {
        await tx.update(roomItems).set({ position: ++n }).where(eq(roomItems.id, id));
        continue;
      }
      await tx.update(roomEntries).set({ position: ++n }).where(eq(roomEntries.id, id));
      for (const r of stored.filter((x) => x.entryId === id)) await tx.update(roomItems).set({ position: ++n }).where(eq(roomItems.id, r.id));
    }
    await recordRoom(tx, viewer, "room.items_ordered", room.id, { order });
  });
}

/** A whole space or folder as the room's page draws it. */
export interface WholeView {
  id: string;
  what: "space" | "folder";
  /** The space's name, or the folder's title. */
  name: string;
  /** The space a folder is in. */
  space: string;
  /** The root page, to link to; null for a space. */
  pageId: string | null;
  position: number;
  gated: boolean;
  opensAfterStepId: string | null;
  /** The pages of it the room shows now (keeping up), or that came in with it (not), as item ids in order. */
  items: string[];
  /** Pages it holds with nothing saved yet, left out without a word (keeping up only). */
  empty: number;
  /** Why none of its pages show, in words (keeping up only). */
  off: string | null;
  /** It holds more pages than a room shows of one entry. */
  cut: boolean;
}

/** Something a room that keeps up is not showing, or is showing an older version of, and why. */
export interface HeldBack {
  /** The item it is, when it has one in the room. */
  itemId: string | null;
  pageId: string;
  title: string;
  /** Where it came from: the whole space or folder's name; null for a page added by itself. */
  from: string | null;
  /** What visitors get of it: nothing, or an older version. */
  showing: number | null;
  why: string;
}

export interface RoomContent {
  keepsUp: boolean;
  entries: WholeView[];
  /** What the room withholds: while it keeps up, each page not shown or shown in an older version; pinned, each item it will not serve. Only pages of spaces the viewer can read. */
  held: HeldBack[];
  /** Pages held back in spaces the viewer cannot read: how many, and why, with no title and no id. */
  heldUnnamed: Array<{ why: string; count: number }>;
  /** Pages that keeping up will bring in at the room's next view, where this was read without writing. */
  arriving: number;
}

/** Why the room withholds a page it holds, in the words its managers read. */
const withdrawnWords = (why: "internal" | "not-a-source" | "another-party" | NotDelivered["why"]): string =>
  why === "internal"
    ? "It is marked internal or confidential."
    : why === "not-a-source"
      ? "Its space does not let rooms show its pages."
      : why === "another-party"
        ? "Its space is another client's, so its pages are for that client's own rooms."
        : WHY_WORDS[why];

/** What stands in for the name of a space, or of a folder in one, that the viewer cannot read. */
const UNREAD_SPACE = "A space you cannot open";
const UNREAD_FOLDER = "A folder in a space you cannot open";

/**
 * What a room's page reads about keeping up: each whole space or folder and what it resolves to now, and, while the
 * room keeps up, every page held back and why (marked internal or confidential, a newest version that may not
 * leave, a space that no longer lets rooms show its pages). For people who may see the room.
 *
 * **A page held back is named only to someone who can read its space.** Seeing a room takes the right to edit pages
 * in the room's own space; a page held back is one visitors do not get (often because it is marked internal or
 * confidential), and it may sit in another space the viewer cannot read. Of those the answer gives how many and why
 * (`heldUnnamed`), never a title or an id, and a space or folder they cannot read is not named either.
 *
 * `readOnly` writes nothing (`keepUp`): what would be brought in is counted in `arriving`.
 */
export async function roomContent(db: DbOrTx, viewer: Viewer, room: RoomRow, opts: { readOnly?: boolean } = {}): Promise<RoomContent> {
  const entries = await liveEntries(db, room);
  const stored = await storedItems(db, room);
  const readable = new Set([...(await listSpaces(db, viewer)), ...(await listSpaces(db, viewer, { archived: "only" }))].map((sp) => sp.id));
  const names = new Map((entries.length ? await db.select({ id: spaces.id, name: spaces.name }).from(spaces).where(and(eq(spaces.organisationId, room.organisationId), inArray(spaces.id, entries.map((e) => e.spaceId)))) : []).filter((sp) => readable.has(sp.id)).map((sp) => [sp.id, sp.name]));
  const roots = entries.flatMap((e) => (e.rootPageId && readable.has(e.spaceId) ? [e.rootPageId] : []));
  const titles = new Map((roots.length ? await db.select({ id: pages.id, title: pages.title }).from(pages).where(and(eq(pages.organisationId, room.organisationId), inArray(pages.id, roots))) : []).map((p) => [p.id, p.title]));
  const view = (e: EntryRow, more: Pick<WholeView, "items" | "empty" | "off" | "cut">): WholeView => ({
    id: e.id,
    what: e.rootPageId ? "folder" : "space",
    name: !readable.has(e.spaceId) ? (e.rootPageId ? UNREAD_FOLDER : UNREAD_SPACE) : e.rootPageId ? (titles.get(e.rootPageId) ?? "A folder") : (names.get(e.spaceId) ?? "A space"),
    space: names.get(e.spaceId) ?? "",
    pageId: readable.has(e.spaceId) ? e.rootPageId : null,
    position: e.position,
    gated: e.gated,
    opensAfterStepId: e.opensAfterStepId,
    ...more,
  });
  if (!room.keepsUp) {
    // A pinned room shows what is pinned; what it withholds all the same (a page marked internal, a space that stopped
    // letting rooms show its pages, another party's page) is said to its managers here, named only to those who read its space.
    const from = await sourceSpaceIds(db, room);
    const kept: Array<HeldBack & { spaceId: string | null }> = [];
    for (const item of stored) {
      if (!item.pageId || item.withdrawnAt) continue;
      const cut = await cutDelivery(db, room, from, item.pageId, item.versionId);
      if (cut.ok || cut.reason !== "withdrawn") continue;
      const [at] = await db.select({ spaceId: pages.spaceId }).from(pages).where(and(eq(pages.organisationId, room.organisationId), eq(pages.id, item.pageId)));
      kept.push({ itemId: item.id, pageId: item.pageId, title: item.title, from: null, showing: null, why: withdrawnWords(cut.why), spaceId: at?.spaceId ?? null });
    }
    const counted = new Map<string, number>();
    for (const h of kept) if (!h.spaceId || !readable.has(h.spaceId)) counted.set(h.why, (counted.get(h.why) ?? 0) + 1);
    return {
      keepsUp: false,
      entries: entries.map((e) => view(e, { items: stored.filter((r) => r.entryId === e.id).map((r) => r.id), empty: 0, off: null, cut: false })),
      held: kept.filter((h) => h.spaceId && readable.has(h.spaceId)).map(({ spaceId: _s, ...h }) => h),
      heldUnnamed: [...counted].map(([why, count]) => ({ why, count })),
      arriving: 0,
    };
  }

  const now = await keepUp(db, room, stored, opts);
  const sources = await sourceSpaceIds(db, room);
  const all: Array<HeldBack & { spaceId: string | null }> = [];
  // Every page held back, with the space it is in: named below only where the viewer can read that space.
  const held = { push: (h: HeldBack, spaceId: string | null) => void all.push({ ...h, spaceId }) };
  const spaceOf = async (pageId: string) => (await db.select({ spaceId: pages.spaceId }).from(pages).where(and(eq(pages.organisationId, room.organisationId), eq(pages.id, pageId))))[0]?.spaceId ?? null;
  const check = async (item: RoomItemRow | null, pageId: string, title: string, from: string | null, spaceId: string | null) => {
    const cut = await cutDelivery(db, room, sources, pageId, null, true);
    if (cut.ok) {
      const passed = ("held" in cut ? cut.held : null) as NotDelivered["why"] | null;
      if (passed) held.push({ itemId: item?.id ?? null, pageId, title, from, showing: cut.version.number, why: WHY_WORDS[passed] }, spaceId);
      return;
    }
    if (cut.why === "no-version") return;
    const why = withdrawnWords(cut.why);
    held.push({ itemId: item?.id ?? null, pageId, title, from, showing: null, why }, spaceId);
  };
  const wholes: WholeView[] = [];
  for (const e of now.entries) {
    const w = view(e.entry, {
      items: e.items.map((i) => i.id),
      empty: e.pages.filter((p) => !p.kept && p.latest === null).length,
      off: e.off === "space" ? `${names.get(e.entry.spaceId) ?? "Its space"} no longer lets rooms show its pages, so none of them show.` : e.off === "party" ? `${names.get(e.entry.spaceId) ?? "Its space"} is another client's now, so none of its pages show.` : null,
      cut: e.cut,
    });
    wholes.push(w);
    const mine = new Map(e.items.map((i) => [i.pageId, i]));
    for (const p of e.pages) {
      if (p.kept) held.push({ itemId: null, pageId: p.id, title: p.title, from: w.name, showing: null, why: KEPT_WORDS[p.kept] }, e.entry.spaceId);
      // Only a page whose newest version is not the one that may leave is asked about again: the rest show their newest.
      else if (p.latest !== null && p.ok?.number !== p.latest && (mine.has(p.id) || !p.ok)) await check(mine.get(p.id) ?? null, p.id, p.title, w.name, e.entry.spaceId);
    }
  }
  const whole = new Set(entries.map((e) => e.id));
  for (const item of now.items) if (item.pageId && (!item.entryId || !whole.has(item.entryId)) && !item.withdrawnAt) await check(item, item.pageId, item.title, null, await spaceOf(item.pageId));
  const unnamed = new Map<string, number>();
  for (const h of all) if (!h.spaceId || !readable.has(h.spaceId)) unnamed.set(h.why, (unnamed.get(h.why) ?? 0) + 1);
  return {
    keepsUp: true,
    entries: wholes,
    held: all.filter((h) => h.spaceId && readable.has(h.spaceId)).map(({ spaceId: _s, ...h }) => h),
    heldUnnamed: [...unnamed].map(([why, count]) => ({ why, count })),
    arriving: now.arriving,
  };
}

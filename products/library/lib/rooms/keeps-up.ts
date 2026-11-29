/**
 * A room that keeps up with its pages (0091). It
 * is the room's managers' choice (`rooms.keeps_up`, off until they switch it on, ./whole.ts), and while it is on:
 *
 * - **Each item shows the newest saved version of its page that may leave**, decided at every view
 *   (`newestThatMayLeave`), never the version it was pinned to. Only a saved version counts: the text people are
 *   typing together is not a version and is never read here. A newest version that may not leave (a credential
 *   found in it, a file not checked yet, a purge) is passed over for the newest one that may; with none, the item
 *   is not shown.
 * - **A space or a folder added whole shows the pages in it now** (`keepUp`): a page made there since appears, one
 *   moved out or put in the trash disappears, in the tree's order, at the entry's place in the room. Each page that
 *   shows is an item of its own (its address, its visits, its controls), brought in the first time it may show.
 *
 * Nothing here decides that something may leave. Every view still goes through `itemView` and `cutDelivery`
 * (./deliver.ts), which ask again whether the page's space is one the room may show, whether it is another party's,
 * how the page is marked, what its versions hold and whether the item's gate is open. What `keepUp` lists is only
 * ever narrower than that: a page marked internal or confidential, or with no version that may leave, gets no item
 * and no title in the room.
 */
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { audit, pages, roomEntries, roomItems, roomPublications, rooms, spaces, spaceTypes, versions, type PageAudience, type PageKind } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { queueFennecSent } from "@/lib/integrations/fennec/sent";
import { emitSignedOff } from "@/lib/suite-events/signed-off";
import { deliverable, type Delivery, type NotDelivered } from "@/lib/outsiders/deliver";
import { keptFromRooms } from "@/lib/pages/classification";
import { slugFor } from "./aliases";
import { presetOf, roomIsOut, sourceSpaceIds, type RoomRow } from "./rooms";

export type EntryRow = typeof roomEntries.$inferSelect;
type ItemRow = typeof roomItems.$inferSelect;

/** The most pages one space or folder shows in a room: past it, the first of them in the tree's order show, and the room's page says so. */
export const MAX_ENTRY_PAGES = 300;

/** A room's whole spaces and folders, in the room's order. */
export async function liveEntries(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">): Promise<EntryRow[]> {
  return db
    .select()
    .from(roomEntries)
    .where(and(eq(roomEntries.organisationId, room.organisationId), eq(roomEntries.roomId, room.id), isNull(roomEntries.removedAt)))
    .orderBy(asc(roomEntries.position), asc(roomEntries.addedAt));
}

/** A page a space or folder holds now, with what a room needs to know before it lists it. */
export interface EntryPage {
  id: string;
  title: string;
  kind: PageKind;
  /** How it is marked, when that keeps it from every room. */
  kept: "internal" | "confidential" | null;
  /** Its newest saved version that is not flagged, purged or empty; null when it has none. */
  ok: { id: string; number: number } | null;
  /** Its newest saved version's number, whatever it holds; null for a page nothing was saved in. */
  latest: number | null;
}

type Where = Pick<EntryRow, "organisationId" | "spaceId" | "rootPageId">;

/**
 * The pages a space (or a page and the pages under it) holds now, in the tree's order: live pages only, never a
 * template, nothing under a page in the trash, and never a page that waits as some room's draft front page
 * (`rooms.front_draft_page_id`, ./front-design.ts): that page is shown to nobody until its manager uses it, so no
 * room that keeps up, and no space added whole, takes it in meanwhile. One more than `MAX_ENTRY_PAGES` is read, so the caller can say
 * the list was cut.
 */
export async function entryPages(db: DbOrTx, at: Where): Promise<EntryPage[]> {
  const top = at.rootPageId ? sql`p.id = ${at.rootPageId}` : sql`p.parent_id IS NULL`;
  const rows = (await db.execute(sql`
    WITH RECURSIVE tree AS (
      SELECT p.id, ARRAY[(p.sort_key || ' ' || p.id) COLLATE "C"] AS path, 1 AS depth
        FROM pages p
       WHERE p.organisation_id = ${at.organisationId} AND p.space_id = ${at.spaceId} AND p.trashed_at IS NULL AND p.template_scope IS NULL AND ${top}
      UNION ALL
      SELECT c.id, t.path || ((c.sort_key || ' ' || c.id) COLLATE "C"), t.depth + 1
        FROM pages c JOIN tree t ON c.parent_id = t.id
       WHERE c.organisation_id = ${at.organisationId} AND c.space_id = ${at.spaceId} AND c.trashed_at IS NULL AND c.template_scope IS NULL AND t.depth < 40
    )
    SELECT p.id, p.title, p.kind, p.audience, p.confidential, ok.id AS ok_id, ok.number AS ok_number,
           (SELECT max(v.number) FROM versions v WHERE v.organisation_id = p.organisation_id AND v.page_id = p.id) AS latest
      FROM tree t
      JOIN pages p ON p.id = t.id AND NOT EXISTS (SELECT 1 FROM rooms r WHERE r.organisation_id = p.organisation_id AND r.front_draft_page_id = p.id)
      LEFT JOIN LATERAL (
        SELECT v.id, v.number FROM versions v
         WHERE v.organisation_id = p.organisation_id AND v.page_id = p.id AND v.purged_at IS NULL AND NOT v.credential_flagged AND (v.markdown IS NOT NULL OR v.blob_hash IS NOT NULL)
         ORDER BY v.number DESC LIMIT 1
      ) ok ON true
     ORDER BY t.path
     LIMIT ${MAX_ENTRY_PAGES + 1}`)) as unknown as Array<{ id: string; title: string; kind: PageKind; audience: PageAudience | null; confidential: boolean | null; ok_id: string | null; ok_number: number | null; latest: number | null }>;
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    kind: r.kind,
    kept: keptFromRooms(r) ? (r.audience === "internal" ? "internal" : "confidential") : null,
    ok: r.ok_id && r.ok_number !== null ? { id: r.ok_id, number: Number(r.ok_number) } : null,
    latest: r.latest === null ? null : Number(r.latest),
  }));
}

/** Whether the entry holds this page now: a live page of its space, with every page above it live, under its root (or anywhere in the space). */
export async function entryHolds(db: DbOrTx, entry: Where, pageId: string): Promise<boolean> {
  const reaches = entry.rootPageId ? sql`id = ${entry.rootPageId}` : sql`parent_id IS NULL`;
  const [row] = (await db.execute(sql`
    WITH RECURSIVE up AS (
      SELECT p.id, p.parent_id, 1 AS depth FROM pages p
       WHERE p.organisation_id = ${entry.organisationId} AND p.space_id = ${entry.spaceId} AND p.id = ${pageId} AND p.trashed_at IS NULL AND p.template_scope IS NULL
      UNION ALL
      SELECT p.id, p.parent_id, up.depth + 1 FROM pages p JOIN up ON p.id = up.parent_id
       WHERE p.organisation_id = ${entry.organisationId} AND p.space_id = ${entry.spaceId} AND p.trashed_at IS NULL AND p.template_scope IS NULL AND up.depth < 40
    )
    SELECT EXISTS (SELECT 1 FROM up WHERE ${reaches}) AS held`)) as unknown as Array<{ held: boolean }>;
  return row?.held === true;
}

/** Whether a space is another party's for this room: a space whose type is for one party, and not the room's own (G6). */
export async function anotherPartys(db: DbOrTx, room: Pick<RoomRow, "organisationId" | "spaceId">, spaceId: string): Promise<boolean> {
  if (spaceId === room.spaceId) return false;
  const [row] = await db
    .select({ one: spaceTypes.forOneParty })
    .from(spaces)
    .innerJoin(spaceTypes, eq(spaceTypes.id, spaces.typeId))
    .where(and(eq(spaces.organisationId, room.organisationId), eq(spaces.id, spaceId)));
  return row?.one === true;
}

/** Served, and `held` says why a newer saved version was passed over (null when this is the newest). */
export type Newest = (Extract<Delivery, { ok: true }> & { held: NotDelivered["why"] | null }) | NotDelivered;

const PASSED_OVER: ReadonlySet<NotDelivered["why"]> = new Set(["flagged", "not-scanned", "pending", "purged"]);

/**
 * The newest saved version of a page that may leave, through the delivery boundary: its newest when that may, else
 * the newest before it that may (a credential found in the newest, a file not checked yet, a purge). A page gone, in
 * the trash or with nothing saved is refused as the boundary refuses it.
 */
export async function newestThatMayLeave(db: DbOrTx, at: { organisationId: string; pageId: string }): Promise<Newest> {
  const newest = await deliverable(db, at, "latest");
  if (newest.ok) return { ...newest, held: null };
  if (!PASSED_OVER.has(newest.why)) return newest;
  const earlier = await db
    .select({ id: versions.id })
    .from(versions)
    .where(and(eq(versions.organisationId, at.organisationId), eq(versions.pageId, at.pageId), isNull(versions.purgedAt), eq(versions.credentialFlagged, false)))
    .orderBy(desc(versions.number))
    .limit(5);
  for (const v of earlier) {
    const d = await deliverable(db, at, { versionId: v.id });
    if (d.ok) return { ...d, held: newest.why };
  }
  return newest;
}

/** The entry an item came in with, while that entry is in the room; null for a page added by itself (or whose entry is not here). */
export async function entryOf(db: DbOrTx, item: Pick<ItemRow, "entryId" | "roomId" | "organisationId">): Promise<EntryRow | null> {
  if (!item.entryId) return null;
  const [row] = await db
    .select()
    .from(roomEntries)
    .where(and(eq(roomEntries.organisationId, item.organisationId), eq(roomEntries.roomId, item.roomId), eq(roomEntries.id, item.entryId), isNull(roomEntries.removedAt)));
  return row ?? null;
}

/** Whether a room keeps up, for a caller that holds only its id. */
export async function keepsUp(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId"> & { keepsUp?: boolean | null }): Promise<boolean> {
  if (room.keepsUp !== undefined) return room.keepsUp === true;
  const [row] = await db.select({ on: rooms.keepsUp }).from(rooms).where(and(eq(rooms.organisationId, room.organisationId), eq(rooms.id, room.id)));
  return row?.on === true;
}

export const titleOf = (title: string) => title.replace(/\s+/g, " ").trim().slice(0, 200) || "Untitled";

/** A page to bring into a room with its entry: the version it starts pinned to. */
export interface BroughtIn {
  pageId: string;
  title: string;
  versionId: string;
  number: number;
}

/**
 * Brings pages into a room as items of an entry, each published as adding it by hand publishes it (its `added`
 * publication, Fennec told, its audit row; in a held room only the audit row, as ./items.ts `published`). A page the
 * entry already has an item for is passed over, so two views at once bring it in once. The caller holds the room's
 * row locked (`FOR UPDATE`) and has decided each page may go in. `position` is where the first goes, the rest after it;
 * left out, each takes the entry's own place (a room that keeps up orders an entry's pages by the tree).
 *
 * `byView` is a page that arrived because someone looked at a room that keeps up (`keepUp`), which nobody did by
 * hand. Its rows say so and are no person's act: the item and its publication are marked `byKeepingUp` (their
 * `addedBy` and `publishedBy`, which must name someone, name whoever added the space or folder it came with), the
 * audit row has no actor and says `by: "keeping-up"`, and the record sent to Fennec names no publisher.
 */
export async function bringIn(tx: DbOrTx, room: RoomRow, entry: EntryRow, picks: readonly BroughtIn[], position?: number, opts: { byView?: boolean } = {}): Promise<string[]> {
  const byView = opts.byView === true;
  if (!picks.length) return [];
  const here = await tx.select({ pageId: roomItems.pageId, entryId: roomItems.entryId, slug: roomItems.slug, aliases: roomItems.aliases, withdrawnAt: roomItems.withdrawnAt }).from(roomItems).where(and(eq(roomItems.roomId, room.id), isNull(roomItems.removedAt)));
  const has = new Set(here.filter((r) => r.entryId === entry.id && !r.withdrawnAt).map((r) => r.pageId));
  const taken = new Set(here.flatMap((r) => [r.slug, ...r.aliases]));
  const preset = await presetOf(tx, room.organisationId, room.preset);
  const ids: string[] = [];
  let at = position;
  for (const pick of picks) {
    if (has.has(pick.pageId)) continue;
    has.add(pick.pageId);
    const title = titleOf(pick.title);
    const base = slugFor(title);
    let slug = base;
    for (let n = 2; taken.has(slug); n++) slug = `${base.slice(0, 74)}-${n}`;
    taken.add(slug);
    const id = newId("rit");
    ids.push(id);
    await tx.insert(roomItems).values({
      id,
      organisationId: room.organisationId,
      roomId: room.id,
      entryId: entry.id,
      position: at === undefined ? entry.position : at++,
      pageId: pick.pageId,
      versionId: pick.versionId,
      gated: entry.gated,
      opensAfterStepId: entry.gated ? entry.opensAfterStepId : null,
      isHome: false,
      slug,
      title,
      summary: null,
      downloads: preset.downloads,
      watermark: preset.watermark,
      print: preset.print,
      addedBy: entry.addedBy,
      byKeepingUp: byView ? true : null,
    });
    const detail = { itemId: id, pageId: pick.pageId, version: pick.number, lockedPageId: null, lockedVersion: null, entryId: entry.id, ...(byView ? { by: "keeping-up", entryAddedBy: entry.addedBy } : {}) };
    const record = (action: string) => tx.insert(audit).values({ id: newId("aud"), organisationId: room.organisationId, actorId: byView ? null : entry.addedBy, action, subjectKind: "room", subjectId: room.id, detail });
    // A room that is not out (held, or a draft) publishes nothing and tells Fennec nothing until it is published.
    if (!roomIsOut(room)) {
      await record("room.item_prepared");
      continue;
    }
    await tx.insert(roomPublications).values({ id: newId("rpb"), organisationId: room.organisationId, roomId: room.id, itemId: id, action: "added", version: pick.number, lockedVersion: null, publishedBy: entry.addedBy, byKeepingUp: byView ? true : null });
    await queueFennecSent(tx, { room, itemId: id, versionId: pick.versionId, by: byView ? null : entry.addedBy });
    await emitSignedOff(tx, { organisationId: room.organisationId, pageId: pick.pageId, version: pick.number, how: "room", roomId: room.id });
    await record("room.item_added");
  }
  return ids;
}

/** Where one whole space or folder stands at this view. */
export interface EntryNow {
  entry: EntryRow;
  /** Why none of its pages show: its space no longer lets rooms show its pages, or is another party's. */
  off: "space" | "party" | null;
  /** The pages it holds now, in the tree's order (at most `MAX_ENTRY_PAGES`). */
  pages: EntryPage[];
  /** It holds more pages than a room shows of one entry. */
  cut: boolean;
  /** Its pages' items that show, in the tree's order. */
  items: ItemRow[];
}

export interface KeptUp {
  /** What the room lists now, in its order: pages added by themselves at their places, each entry's pages at the entry's. */
  items: ItemRow[];
  entries: EntryNow[];
  /** Pages that may show and have no item yet, left as they are because the caller only reads (`readOnly`): the next view of the room brings them in. */
  arriving: number;
}

/**
 * What a room that keeps up lists at this view, given its live items as stored. Each whole space or folder is read
 * again: a page in it that may show and has no item yet is brought in, and its items are listed in the tree's order
 * under their pages' own titles. An item of an entry is left out when its page is no longer in the entry, is marked
 * internal or confidential, or has no saved version that may leave; when the entry's space no longer lets rooms show
 * its pages or is another party's, none of its pages are listed. A page already in the room (added by itself, or
 * through another entry) is not brought in twice, and one its owner took out is not brought back.
 *
 * `itemView` still decides what each listed item serves, to whom.
 *
 * `readOnly` writes nothing: a page with no item yet is counted (`arriving`) and left for the next view that may
 * write, so a caller that says it only reads (MCP's read_room) does only that.
 */
export async function keepUp(db: DbOrTx, room: RoomRow, stored: ItemRow[], opts: { readOnly?: boolean } = {}): Promise<KeptUp> {
  const entries = await liveEntries(db, room);
  if (!entries.length) return { items: stored, entries: [], arriving: 0 };
  const sources = await sourceSpaceIds(db, room);
  const now: EntryNow[] = [];
  for (const entry of entries) {
    const off = !sources.has(entry.spaceId) ? "space" : (await anotherPartys(db, room, entry.spaceId)) ? "party" : null;
    const read = off ? [] : await entryPages(db, entry);
    now.push({ entry, off, pages: read.slice(0, MAX_ENTRY_PAGES), cut: read.length > MAX_ENTRY_PAGES, items: [] });
  }
  const mayShow = (p: EntryPage): p is EntryPage & { ok: { id: string; number: number } } => !p.kept && !!p.ok;
  const live = (rows: ItemRow[]) => rows.filter((r) => !r.withdrawnAt);
  const inRoom = new Set(live(stored).map((r) => r.pageId));
  const missing = now.map((e) => {
    const picks = e.pages.filter((p) => mayShow(p) && !inRoom.has(p.id));
    for (const p of picks) inRoom.add(p.id);
    return { entry: e.entry, picks };
  });
  let rows = stored;
  let arriving = 0;
  if (missing.some((m) => m.picks.length)) {
    // A page its owner took out of the room stays out: only a page the entry never had an item for comes in.
    const out = await db
      .select({ entryId: roomItems.entryId, pageId: roomItems.pageId })
      .from(roomItems)
      .where(and(eq(roomItems.roomId, room.id), inArray(roomItems.entryId, missing.map((m) => m.entry.id)), isNotNull(roomItems.removedAt)));
    const takenOut = new Set(out.map((r) => `${r.entryId} ${r.pageId}`));
    const coming = missing.map((m) => ({ entry: m.entry, picks: m.picks.filter((p) => !takenOut.has(`${m.entry.id} ${p.id}`)) })).filter((m) => m.picks.length);
    if (coming.length && opts.readOnly) arriving = coming.reduce((n, m) => n + m.picks.length, 0);
    else if (coming.length) {
      await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT 1 FROM rooms WHERE id = ${room.id} FOR UPDATE`);
        // Read again under the lock: another view may have brought the same pages in, by itself or through another entry.
        const there = new Set((await tx.select({ pageId: roomItems.pageId }).from(roomItems).where(and(eq(roomItems.roomId, room.id), isNull(roomItems.removedAt), isNull(roomItems.withdrawnAt)))).map((r) => r.pageId));
        // And each entry as it stands now, not as it was read before the lock: its manager may have just said its pages
        // open after a step (`setEntryOpens`, which holds this lock), or taken it out. A page must never go in open
        // because the entry was read a moment too early.
        const fresh = new Map((await liveEntries(tx, room)).map((e) => [e.id, e]));
        for (const m of coming) {
          const entry = fresh.get(m.entry.id);
          if (!entry) continue;
          const picks = m.picks.filter((p) => !there.has(p.id));
          for (const p of picks) there.add(p.id);
          await bringIn(tx, room, entry, picks.map((p) => ({ pageId: p.id, title: p.title, versionId: p.ok!.id, number: p.ok!.number })), undefined, { byView: true });
        }
      });
      rows = await db.select().from(roomItems).where(and(eq(roomItems.organisationId, room.organisationId), eq(roomItems.roomId, room.id), isNull(roomItems.removedAt))).orderBy(asc(roomItems.position));
    }
  }
  const mine = new Map(now.map((e) => [e.entry.id, e]));
  for (const e of now) {
    const byPage = new Map(live(rows).filter((r) => r.entryId === e.entry.id).map((r) => [r.pageId, r]));
    e.items = e.pages.flatMap((p) => {
      const row = byPage.get(p.id);
      return row && mayShow(p) ? [{ ...row, title: titleOf(p.title) }] : [];
    });
  }
  // The title a view shows is kept on the item, so an item withdrawn later (its page marked internal, moved out, put
  // in the trash) still answers under the last title it was shown with, never one its page was given since
  // (./deliver.ts `namedNow`). No person's act and nobody's name: not written by a caller that only reads.
  if (!opts.readOnly) {
    const renamed = now.flatMap((e) => e.items).filter((i) => rows.find((r) => r.id === i.id)?.title !== i.title);
    for (const i of renamed) await db.update(roomItems).set({ title: i.title }).where(and(eq(roomItems.id, i.id), eq(roomItems.roomId, room.id), isNull(roomItems.removedAt)));
  }
  // One order for both: a page added by itself at its place, an entry's pages together at the entry's.
  const places: Array<{ at: number; second: number; items: ItemRow[] }> = [
    ...rows.filter((r) => !r.entryId || !mine.has(r.entryId)).map((r) => ({ at: r.position, second: 1, items: [r] })),
    ...now.map((e) => ({ at: e.entry.position, second: 0, items: e.items })),
  ];
  places.sort((a, b) => a.at - b.at || a.second - b.second);
  return { items: places.flatMap((p) => p.items), entries: now, arriving };
}

/**
 * A room's front page: what a visitor lands on, and how its owner chooses it.
 *
 * **Standard** is the list this module builds: every item with its title, a line about it, what kind of thing it
 * is, and "New" or "Updated" since this visitor was last here, in the sections its owner named (0093).
 * **Custom** is an item marked as the room's home (`room_items.is_home`, the one mechanism there is: the item
 * dialog's and `prepare_room`'s too), usually an interactive page with its own design; `setFrontPage` marks and
 * un-marks it under the same rules `updateItem` holds (one home at most, never a reference).
 *
 * Nothing here widens what a visitor may read. Every line is built from the `ItemView` lib/rooms/deliver.ts already
 * decided for this reader at this view:
 *
 * - **A line about it** is the item's summary, which a shut item shows today; where none is set, the opening words of
 *   a doc's own published text, and only of the open cut of an item that is open to this reader. A shut item gives no
 *   excerpt, of its body or of its shorter version; neither does anything not served (withdrawn, not ready, locked).
 * - **Its kind** is read from what is served. An item that is shut with nothing to show says no kind at all.
 * - **New and Updated** come from the room's publications and this visitor's own visits, never anyone else's.
 */
import { and, eq, gt, inArray, isNull, lte, max } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { roomItems, roomPublications, visitItems, visits } from "@/lib/db/schema";
import { getPage } from "@/lib/pages/queries";
import type { Viewer } from "@/lib/spaces/access";
import { referenceOf, type ItemView } from "./deliver";
import { addItem, anotherParty, lockRoom, namedOrLatest } from "./items";
import { possessive } from "./possessive";
import { fillText, type ReaderFields } from "./reader";
import { recordRoom, requireRoomManager, RoomRefusal } from "./rooms";
import { docBlocks } from "./visits/parts";
import { RESUME_MS } from "./visits/track";

/** What kind of thing an item is, as a visitor would call it. */
export type FrontKind = "page" | "interactive" | "pdf" | "deck" | "image" | "video" | "file" | "document";

export const KIND_WORDS: Record<FrontKind, string> = {
  page: "Page",
  interactive: "Interactive",
  pdf: "PDF",
  deck: "Deck",
  image: "Image",
  video: "Video",
  file: "File",
  document: "Document",
};

const DECK_TYPES = new Set(["application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/vnd.ms-powerpoint", "application/vnd.oasis.opendocument.presentation", "application/x-iwork-keynote-sffkey", "application/vnd.apple.keynote"]);
const DECK_NAME = /\.(pptx?|key|odp)$/i;

/** The kind of what this reader is served; null for an item with nothing served (shut with no shorter version, withdrawn, not ready). */
export function kindOf(view: ItemView): FrontKind | null {
  if (view.state === "reference") return "document";
  if (view.state !== "open") return null;
  if (view.page.kind === "doc") return "page";
  if (view.page.kind === "artifact") return "interactive";
  const type = view.version.blob?.contentType ?? "";
  if (type === "application/pdf") return "pdf";
  if (DECK_TYPES.has(type) || DECK_NAME.test(view.version.fileName ?? "")) return "deck";
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  return "file";
}

/** Whether a gated item is shut for this reader: nothing of it, or only its shorter version, is served. */
export const isShut = (view: ItemView): boolean => view.item.gated && (view.state === "locked" || (view.state === "open" && view.cut === "locked"));

export const EXCERPT_CHARS = 180;

/** A version's opening words never change, so they are read once per version (as lib/rooms/visits/parts.ts keeps a doc's parts). */
const openings = new Map<string, string>();

/** The opening words of a doc's text as the room draws it: its first paragraphs, never a heading, links as their words. */
export function openingOf(markdown: string): string {
  let out = "";
  for (const block of docBlocks(markdown)) {
    if (block.level > 0) continue;
    const text = block.text.replace(/￼/g, " ").replace(/\s+/g, " ").trim();
    if (!text) continue;
    out = out ? `${out} ${text}` : text;
    // A little past the cut, so filling a reader's field never leaves the excerpt short.
    if (out.length >= EXCERPT_CHARS * 2) break;
  }
  return out;
}

/** Cut at a word, with an ellipsis, when it runs past the measure. */
export function cutAtWord(text: string, chars = EXCERPT_CHARS): string {
  if (text.length <= chars) return text;
  const head = text.slice(0, chars + 1);
  const at = head.lastIndexOf(" ");
  return `${head.slice(0, at > chars * 0.6 ? at : chars).replace(/[\s.,;:!?(\[-]+$/, "")}…`;
}

/**
 * The opening words of an item's own published text, for an item with no summary: a doc, open to this reader, in its
 * open cut. Anything else is null: a shut item (its body is not theirs yet, and its shorter version is not what the
 * item is), a file or an interactive page (no text of theirs to quote), and whatever is not served.
 */
export function excerptOf(view: ItemView, fields: ReaderFields): string | null {
  if (view.state !== "open" || view.cut !== "open" || isShut(view) || view.page.kind !== "doc" || !view.version.markdown) return null;
  let opening = openings.get(view.version.id);
  if (opening === undefined) {
    opening = openingOf(view.version.markdown);
    if (openings.size > 2000) openings.delete(openings.keys().next().value!);
    openings.set(view.version.id, opening);
  }
  // Filled as the doc itself is filled for this reader (lib/rooms/reader.ts), so "Hello {first name}" reads the same in both places.
  return opening ? cutAtWord(fillText(opening, fields)) : null;
}

export type Change = "new" | "updated";

export const CHANGE_WORDS: Record<Change, string> = { new: "New", updated: "Updated" };

export interface FrontEntry {
  view: ItemView;
  kind: FrontKind | null;
  /** The item's summary, else its opening words where it may give them; null for neither. */
  about: string | null;
  /** True when `about` is the item's own opening words rather than a summary its owner wrote. */
  excerpt: boolean;
  change: Change | null;
  shut: boolean;
}

export interface FrontSection {
  /** The owner's heading; null for the items given none. */
  heading: string | null;
  entries: FrontEntry[];
}

/** What the list calls the items with no heading when they follow a headed section. */
export const REST_HEADING = "Also in this room";

const sectionKey = (section: string | null) => section?.trim().toLowerCase() || "";

/**
 * The standard front page's list: the room's items in its own order, in the sections their owner named. Items
 * sharing a heading (whatever its case) are drawn together, the section standing where its first item stands; the
 * items with no heading are one group by the same rule. The home item and withdrawn items are not listed.
 */
export function frontPage(views: readonly ItemView[], opts: { fields: ReaderFields; changes?: ReadonlyMap<string, Change> }): FrontSection[] {
  const sections = new Map<string, FrontSection>();
  for (const view of views) {
    if (view.item.isHome || view.state === "withdrawn") continue;
    const key = sectionKey(view.item.section);
    let section = sections.get(key);
    if (!section) sections.set(key, (section = { heading: key ? view.item.section!.trim() : null, entries: [] }));
    const shut = isShut(view);
    const summary = view.item.summary?.trim() || null;
    const excerpt = summary ? null : excerptOf(view, opts.fields);
    section.entries.push({ view, kind: kindOf(view), about: summary ?? excerpt, excerpt: !summary && !!excerpt, change: opts.changes?.get(view.item.id) ?? null, shut });
  }
  return [...sections.values()];
}

/** How many items the list holds. */
export const countEntries = (sections: readonly FrontSection[]) => sections.reduce((n, s) => n + s.entries.length, 0);

/**
 * What changed since this visitor was last here: an item added ("new") or published again ("updated") after their
 * previous visit ended, and not opened by them since. A visit still going (heard from within `RESUME_MS`, as
 * lib/rooms/visits/ingest.ts resumes one) is this visit, not the last one, so a mark stays through the visit until
 * the item is opened. Someone on their first visit has nothing to compare with: nothing is marked.
 */
export async function changesSince(db: DbOrTx, inviteeId: string, itemIds: readonly string[], now = new Date()): Promise<Map<string, Change>> {
  const out = new Map<string, Change>();
  if (!itemIds.length) return out;
  const [last] = await db
    .select({ at: max(visits.lastBeatAt) })
    .from(visits)
    .where(and(eq(visits.inviteeId, inviteeId), lte(visits.lastBeatAt, new Date(now.getTime() - RESUME_MS))));
  const since = last?.at;
  if (!since) return out;
  const pubs = await db
    .select({ itemId: roomPublications.itemId, action: roomPublications.action, at: roomPublications.publishedAt })
    .from(roomPublications)
    .where(and(inArray(roomPublications.itemId, [...itemIds]), inArray(roomPublications.action, ["added", "published"]), gt(roomPublications.publishedAt, since)));
  if (!pubs.length) return out;
  const opened = new Map(
    (
      await db
        .select({ itemId: visitItems.itemId, at: max(visitItems.lastAt) })
        .from(visitItems)
        .innerJoin(visits, eq(visits.id, visitItems.visitId))
        .where(and(eq(visits.inviteeId, inviteeId), inArray(visitItems.itemId, [...new Set(pubs.map((p) => p.itemId))]), gt(visitItems.lastAt, since)))
        .groupBy(visitItems.itemId)
    ).map((r) => [r.itemId, r.at]),
  );
  for (const id of itemIds) {
    const mine = pubs.filter((p) => p.itemId === id);
    if (!mine.length) continue;
    const latest = Math.max(...mine.map((p) => p.at.getTime()));
    const seen = opened.get(id);
    if (seen && seen.getTime() >= latest) continue;
    out.set(id, mine.some((p) => p.action === "added") ? "new" : "updated");
  }
  return out;
}

export const SECTION_MAX = 80;

/** A heading as its owner typed it: one line, trimmed; blank is none. */
export function parseSection(raw: string | null | undefined): string | null {
  const section = (raw ?? "").replace(/\s+/g, " ").trim();
  if (section.length > SECTION_MAX) throw new RoomRefusal(`A section's heading is at most ${SECTION_MAX} characters.`);
  return section || null;
}

/**
 * The headings a room's items are listed under (0093), several at once: the front page panel's one Save. Each item
 * named is a live item of this room; a heading that matches another's but for its case takes that one's spelling, so
 * "pricing" joins "Pricing" instead of standing beside it. Only the room's managers.
 */
export async function setSections(db: Db, viewer: Viewer, roomId: string, entries: ReadonlyArray<{ itemId: string; section: string | null }>): Promise<void> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  const wanted = entries.map((e) => ({ itemId: e.itemId, section: parseSection(e.section) }));
  await db.transaction(async (tx) => {
    await lockRoom(tx, room.id);
    const live = await tx.select({ id: roomItems.id, section: roomItems.section }).from(roomItems).where(and(eq(roomItems.roomId, room.id), eq(roomItems.organisationId, room.organisationId), isNull(roomItems.removedAt)));
    const now = new Map(live.map((i) => [i.id, i.section]));
    if (wanted.some((w) => !now.has(w.itemId))) throw new RoomRefusal("The room's items changed while you were naming its sections. Try again.");
    // One spelling per heading: the first one given in this save wins, else the one the room already has.
    const spelling = new Map<string, string>();
    for (const w of wanted) if (w.section && !spelling.has(sectionKey(w.section))) spelling.set(sectionKey(w.section), w.section);
    const changed: Array<{ itemId: string; section: string | null }> = [];
    for (const w of wanted) {
      const section = w.section ? spelling.get(sectionKey(w.section))! : null;
      if ((now.get(w.itemId) ?? null) === section) continue;
      await tx.update(roomItems).set({ section }).where(eq(roomItems.id, w.itemId));
      changed.push({ itemId: w.itemId, section });
    }
    if (changed.length) await recordRoom(tx, viewer, "room.sections_set", room.id, { items: changed });
  });
}

/**
 * Which front page a room has: `itemId` makes that item the room's home (Custom), null takes the home off
 * (Standard). The home is `room_items.is_home`, as the item dialog and `prepare_room` set it, under the same rules
 * as `updateItem`: one at most (another marked gives way), never a document another product keeps. Its other
 * settings are not touched. Only the room's managers; audited as the item change it is.
 */
export async function setFrontPage(db: Db, viewer: Viewer, roomId: string, itemId: string | null): Promise<void> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  await db.transaction(async (tx) => {
    await lockRoom(tx, room.id);
    const live = await tx.select().from(roomItems).where(and(eq(roomItems.roomId, room.id), eq(roomItems.organisationId, room.organisationId), isNull(roomItems.removedAt)));
    const item = itemId ? live.find((i) => i.id === itemId) : null;
    if (itemId && !item) throw new RoomRefusal("That item is not in the room any more.");
    if (item && referenceOf(item)) throw new RoomRefusal("A document from another product cannot be the room's home: the home is a doc or an interactive page of the room's own.");
    for (const other of live.filter((i) => i.isHome && i.id !== itemId)) {
      await tx.update(roomItems).set({ isHome: false }).where(eq(roomItems.id, other.id));
      await recordRoom(tx, viewer, "room.item_changed", room.id, { itemId: other.id, isHome: false });
    }
    if (item && !item.isHome) {
      await tx.update(roomItems).set({ isHome: true }).where(eq(roomItems.id, item.id));
      await recordRoom(tx, viewer, "room.item_changed", room.id, { itemId: item.id, isHome: true });
    }
  });
}

/**
 * An interactive page added to the room as its front page, in one step: `addItem` with `isHome`, so it is checked,
 * pinned (its latest named version, else its latest) and published as any item is. One already in the room is made
 * the front page as it stands. Another party's page is refused, as the builder's picker refuses it.
 */
export async function addFrontPage(db: Db, viewer: Viewer, roomId: string, pageId: string): Promise<string> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  const page = await getPage(db, viewer, pageId);
  if (!page || page.trashedAt) throw new RoomRefusal("That page does not exist, or you cannot open it.");
  if (page.kind !== "artifact") throw new RoomRefusal("A custom front page is an interactive page. Choose one, or keep the standard front page.");
  const [already] = await db.select({ id: roomItems.id }).from(roomItems).where(and(eq(roomItems.roomId, room.id), eq(roomItems.organisationId, room.organisationId), eq(roomItems.pageId, page.id), isNull(roomItems.removedAt)));
  if (already) {
    await setFrontPage(db, viewer, roomId, already.id);
    return already.id;
  }
  const party = await anotherParty(db, viewer, room, page.spaceId);
  if (party) throw new RoomRefusal(`${page.title} is in ${possessive(party)} space, so it is for ${party}: it cannot go in another party's room.`);
  return addItem(db, viewer, roomId, { pageId: page.id, version: await namedOrLatest(db, viewer.organisationId, page.id), isHome: true });
}

/**
 * A custom room (the owner's ruling): a room whose front page is
 * Custom and whose home item is an open interactive page IS that page. This is the server's half: whether a room is
 * one for this reader now, and what its page leaves out, read from the page's own stored source (never from what
 * the frame says of itself), so the room draws its own fallback for exactly that and nobody is stranded.
 *
 * A home that is shut, a doc, or missing is no custom room: the visitor gets the standard pages, with the gate's
 * prompt where it belongs. Nothing here widens what is served: the view was decided by lib/rooms/deliver.ts.
 */
import type { DbOrTx } from "@/lib/db/client";
import { artifactVersion, readText } from "@/lib/artifacts/read";
import type { BlobStore } from "@/lib/files/store";
import type { ItemView } from "./deliver";
import { attr, parseDocument, walk } from "@/lib/artifacts/parse";
import { elementItems, NO_ELEMENTS, uncovered, unmatched, type ElementsUsed, type RoomElementItem } from "./elements";
import type { FrontSectionData } from "./front-data";

/** A page's elements never change within a version, so they are read once per version. */
const read = new Map<string, ElementsUsed>();

/** What was read of a version before, if it was. */
export const rememberedElements = (versionId: string): ElementsUsed | undefined => read.get(versionId);

/** The room elements a page's HTML places. `cacheKey` is the version's id. */
export function elementsUsed(html: string, cacheKey?: string): ElementsUsed {
  const known = cacheKey ? read.get(cacheKey) : undefined;
  if (known) return known;
  const used: ElementsUsed = { list: false, sections: [], links: [], ask: false, name: false, sender: false, note: false };
  walk(parseDocument(html), (el) => {
    const items = attr(el, "data-room-items");
    if (items !== null) {
      const section = attr(el, "data-room-section")?.trim();
      if (section) used.sections.push(section);
      else used.list = true;
    }
    const item = attr(el, "data-room-item")?.trim();
    if (item) used.links.push(item);
    if (attr(el, "data-room-ask") !== null) used.ask = true;
    if (attr(el, "data-room-name") !== null) used.name = true;
    if (attr(el, "data-room-sender") !== null) used.sender = true;
    if (attr(el, "data-room-note") !== null) used.note = true;
    const says = (attr(el, "data-room-uses") ?? "").toLowerCase().split(/[\s,]+/);
    if (says.includes("items")) used.list = true;
    if (says.includes("ask")) used.ask = true;
    if (says.includes("name")) used.name = true;
    if (says.includes("sender")) used.sender = true;
    if (says.includes("note")) used.note = true;
  });
  if (cacheKey) {
    if (read.size > 500) read.clear();
    read.set(cacheKey, used);
  }
  return used;
}

export type CustomHome = Extract<ItemView, { state: "open" }>;

/** The home item's view, when it makes the room a custom room for this reader: an interactive page, served open. */
export const customHome = (home: ItemView | null | undefined): CustomHome | null =>
  home && home.item.isHome && home.state === "open" && home.page.kind === "artifact" && !(home.item.gated && home.cut === "locked") ? home : null;

export interface CustomRoomPlan {
  items: RoomElementItem[];
  used: ElementsUsed;
  /** What the room draws for itself, because the page leaves it out (or runs with its scripts off). */
  needs: { items: boolean; ask: boolean };
  /** What the page's links name that the room does not hold (a layout made for another room): each opens the room's list instead. */
  missing: string[];
}

/** What the page places, and what it leaves for the room to draw. `sections` is the list as this reader gets it. */
export async function customRoomPlan(db: DbOrTx, store: BlobStore, organisationId: string, served: { pageId: string; versionId: string }, sections: readonly FrontSectionData[]): Promise<CustomRoomPlan> {
  const items = elementItems(sections);
  const version = await artifactVersion(db, { organisationId, pageId: served.pageId }, { id: served.versionId });
  // A version served with its scripts off places nothing, whatever its source says.
  const used = !version || version.sandboxFlag ? NO_ELEMENTS : (rememberedElements(version.id) ?? elementsUsed(await readText(store, version.entryHash), version.id));
  return { items, used, needs: { items: uncovered(items, used).length > 0, ask: !used.ask }, missing: unmatched(items, used) };
}

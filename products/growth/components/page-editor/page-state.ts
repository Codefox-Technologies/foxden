import {
  clonePageBlock,
  newColumnChild,
  newSlotChild,
  PAGE_BLOCK_KINDS,
  PAGE_LIMITS,
  versionFor,
  type AnyPageBlock,
  type PageBlock,
  type PageBlockType,
  type PageColumnChild,
  type PageColumnsBlock,
  type PageDocument,
  type PageSlotChild,
  type PersonaliseBlock,
} from "@/lib/pages/document";

/**
 * A block sits at the top of the page, in a column of a columns block, or in a slot of a personalised
 * block (its first "column" is for visitors it knows, its second for everyone else). Pure functions;
 * nothing here knows React.
 */

export interface PagePlace {
  index: number;
  column?: number;
  at?: number;
}

/**
 * Nothing on A (the page itself) or with no tab; on B to D, the page's name and address, which every
 * variant shares.
 */
export function variantLocks(letter: string | null): { name: string | null; address: string | null } {
  if (!letter || letter === "A") return { name: null, address: null };
  return { name: "The page's own name: change it on variant A, the page.", address: "A variant shares the page's address: change it on variant A." };
}

/** A personalised block's two slots are yes then no. */
export type PageHolder = PageColumnsBlock | PersonaliseBlock;
export const isHolder = (b: AnyPageBlock): b is PageHolder => b.type === "columns" || b.type === "personalise";
export const listsOf = (top: PageHolder): AnyPageBlock[][] => (top.type === "columns" ? top.columns.map((c) => c.blocks) : [top.yes, top.no]);
function withLists(top: PageHolder, lists: AnyPageBlock[][]): PageHolder {
  if (top.type === "columns") return { ...top, columns: lists.map((blocks) => ({ blocks: blocks as PageColumnChild[] })) };
  return { ...top, yes: lists[0] as PageSlotChild[], no: lists[1] as PageSlotChild[] };
}
export const roomIn = (top: PageHolder): number => (top.type === "columns" ? PAGE_LIMITS.columnBlocks : PAGE_LIMITS.personaliseSlotBlocks);

export function findPageBlock(doc: PageDocument, id: string | null): { block: AnyPageBlock; place: PagePlace; parent: PageHolder | null } | null {
  if (!id) return null;
  for (const [index, top] of doc.blocks.entries()) {
    if (top.id === id) return { block: top, place: { index }, parent: null };
    if (isHolder(top)) {
      for (const [column, blocks] of listsOf(top).entries()) {
        const at = blocks.findIndex((child) => child.id === id);
        if (at >= 0) return { block: blocks[at]!, place: { index, column, at }, parent: top };
      }
    }
  }
  return null;
}

/** The block itself, or the columns block holding it. */
export function topOfPage(doc: PageDocument, id: string | null): string | null {
  const found = findPageBlock(doc, id);
  return found ? (found.parent?.id ?? found.block.id) : null;
}

export function updatePageBlock(doc: PageDocument, id: string, change: (block: AnyPageBlock) => AnyPageBlock): PageDocument {
  return {
    ...doc,
    blocks: doc.blocks.map((top) => {
      if (top.id === id) return change(top) as PageBlock;
      if (!isHolder(top) || !listsOf(top).some((blocks) => blocks.some((b) => b.id === id))) return top;
      return withLists(
        top,
        listsOf(top).map((blocks) => blocks.map((b) => (b.id === id ? change(b) : b))),
      );
    }),
  };
}

/** The document's version follows what it now holds (a menu or a languages row needs version 2). */
export function insertPageBlock(doc: PageDocument, index: number, block: PageBlock): PageDocument {
  const at = Math.max(0, Math.min(index, doc.blocks.length));
  return versionFor({ ...doc, blocks: [...doc.blocks.slice(0, at), block, ...doc.blocks.slice(at)] });
}

/** At the end unless `at` says where. */
export function insertInPageColumn(doc: PageDocument, holderId: string, column: number, type: PageColumnChild["type"] | PageSlotChild["type"], at?: number): { doc: PageDocument; id: string } {
  const holder = doc.blocks.find((b) => b.id === holderId);
  const child = holder?.type === "personalise" ? newSlotChild(type) : newColumnChild(type as PageColumnChild["type"]);
  const next = updatePageBlock(doc, holderId, (top) => {
    const t = top as PageHolder;
    return withLists(
      t,
      listsOf(t).map((blocks, i) => {
        if (i !== column || blocks.length >= roomIn(t)) return blocks;
        const where = at ?? blocks.length;
        return [...blocks.slice(0, where), child, ...blocks.slice(where)];
      }),
    );
  });
  return { doc: next, id: child.id };
}

export function removePageBlock(doc: PageDocument, id: string): PageDocument {
  const found = findPageBlock(doc, id);
  if (!found) return doc;
  if (!found.parent) return { ...doc, blocks: doc.blocks.filter((b) => b.id !== id) };
  return updatePageBlock(doc, found.parent.id, (top) => withLists(top as PageHolder, listsOf(top as PageHolder).map((blocks) => blocks.filter((b) => b.id !== id))));
}

/** Answers the copy's id. */
export function duplicatePageBlock(doc: PageDocument, id: string): { doc: PageDocument; id: string | null } {
  const found = findPageBlock(doc, id);
  if (!found) return { doc, id: null };
  const copy = clonePageBlock(found.block);
  if (!found.parent) return { doc: insertPageBlock(doc, found.place.index + 1, copy as PageBlock), id: copy.id };
  const next = updatePageBlock(doc, found.parent.id, (top) => {
    const t = top as PageHolder;
    return withLists(
      t,
      listsOf(t).map((blocks, i) => (i === found.place.column && blocks.length < roomIn(t) ? [...blocks.slice(0, found.place.at! + 1), copy, ...blocks.slice(found.place.at! + 1)] : blocks)),
    );
  });
  return { doc: next, id: copy.id };
}

export function reorderPage(doc: PageDocument, ids: readonly string[]): PageDocument {
  const byId = new Map(doc.blocks.map((b) => [b.id, b]));
  return { ...doc, blocks: ids.map((id) => byId.get(id)!).filter(Boolean) };
}

export function reorderPageColumn(doc: PageDocument, holderId: string, column: number, ids: readonly string[]): PageDocument {
  return updatePageBlock(doc, holderId, (top) => {
    const t = top as PageHolder;
    const byId = new Map((listsOf(t)[column] ?? []).map((b) => [b.id, b]));
    return withLists(
      t,
      listsOf(t).map((blocks, i) => (i === column ? ids.map((x) => byId.get(x)!).filter(Boolean) : blocks)),
    );
  });
}

/**
 * Taking the third away moves its blocks to the end of the second column, as far as it has room, so
 * nothing is lost without the person seeing it.
 */
export function setColumnCount(doc: PageDocument, columnsId: string, count: 2 | 3): PageDocument {
  return updatePageBlock(doc, columnsId, (top) => {
    const t = top as PageColumnsBlock;
    if (t.columns.length === count) return t;
    if (count === 3) return { ...t, columns: [...t.columns, { blocks: [newColumnChild("heading"), newColumnChild("text")] }] };
    const [first, second, third] = t.columns as [PageColumnsBlock["columns"][0], PageColumnsBlock["columns"][0], PageColumnsBlock["columns"][0]];
    const room = PAGE_LIMITS.columnBlocks - second.blocks.length;
    return { ...t, columns: [first, { blocks: [...second.blocks, ...third.blocks.slice(0, Math.max(0, room))] }] };
  });
}

/** Kept apart from the email editor's. */
export const PAGE_DRAG_TYPE = "application/x-growth-page-block";
const KINDS = new Set<string>(PAGE_BLOCK_KINDS.map((k) => k.type));
export const isPageBlockType = (v: string): v is PageBlockType => KINDS.has(v);

/**
 * Only the words go in: everything else of the block stays the person's, even when they changed it after
 * asking. A block of another kind, or columns that are no longer as many, changes nothing.
 */
export function wordsInto(current: PageBlock, drafted: PageBlock): PageBlock {
  if (current.type === "hero" && drafted.type === "hero") return { ...current, heading: drafted.heading, text: drafted.text, button: { ...current.button, label: drafted.button.label } };
  if (current.type === "heading" && drafted.type === "heading") return { ...current, content: drafted.content };
  if (current.type === "text" && drafted.type === "text") return { ...current, content: drafted.content };
  if (current.type === "button" && drafted.type === "button") return { ...current, label: drafted.label };
  if (current.type === "columns" && drafted.type === "columns" && current.columns.length === drafted.columns.length) {
    return {
      ...current,
      columns: current.columns.map((col, i) => {
        const words = drafted.columns[i]!.blocks;
        const kind = (t: PageColumnChild["type"]) => words.find((w) => w.type === t);
        const blocks = col.blocks.map((kid) => {
          const w = kind(kid.type);
          if (kid.type === "heading" && w?.type === "heading") return { ...kid, content: w.content };
          if (kid.type === "text" && w?.type === "text") return { ...kid, content: w.content };
          if (kid.type === "button" && w?.type === "button") return { ...kid, label: w.label };
          return kid;
        });
        // A heading or words the column lacked come in as the draft placed them.
        const added = words.filter((w) => (w.type === "heading" || w.type === "text") && !col.blocks.some((k) => k.type === w.type));
        return { blocks: [...added.filter((w) => w.type === "heading"), ...blocks, ...added.filter((w) => w.type === "text")].slice(0, 6) };
      }),
    };
  }
  return current;
}

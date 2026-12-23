import { cloneBlock, newBlock, type Block, type BlockType, type ColumnChild, type EmailDocument } from "@/lib/design/document";

/** Pure functions; nothing here knows React. */

export type AnyBlock = Block | ColumnChild;

/** Its top-level index, and for a column's block its column and index in it. */
export interface Place {
  index: number;
  column?: 0 | 1;
  at?: number;
}

export function findBlock(doc: EmailDocument, id: string | null): { block: AnyBlock; place: Place; parent: Block | null } | null {
  if (!id) return null;
  for (const [index, top] of doc.blocks.entries()) {
    if (top.id === id) return { block: top, place: { index }, parent: null };
    if (top.type === "columns") {
      for (const column of [0, 1] as const) {
        const at = top.columns[column].blocks.findIndex((child) => child.id === id);
        if (at >= 0) return { block: top.columns[column].blocks[at]!, place: { index, column, at }, parent: top };
      }
    }
  }
  return null;
}

/** The block itself, or the two-column block holding it. */
export function topOf(doc: EmailDocument, id: string | null): string | null {
  const found = findBlock(doc, id);
  return found ? (found.parent?.id ?? found.block.id) : null;
}

export function updateBlock(doc: EmailDocument, id: string, change: (block: AnyBlock) => AnyBlock): EmailDocument {
  return {
    ...doc,
    blocks: doc.blocks.map((top) => {
      if (top.id === id) return change(top) as Block;
      if (top.type !== "columns" || !top.columns.some((c) => c.blocks.some((b) => b.id === id))) return top;
      return { ...top, columns: top.columns.map((c) => ({ blocks: c.blocks.map((b) => (b.id === id ? (change(b) as ColumnChild) : b)) })) as typeof top.columns };
    }),
  };
}

export function insertBlock(doc: EmailDocument, index: number, block: Block): EmailDocument {
  const at = Math.max(0, Math.min(index, doc.blocks.length));
  return { ...doc, blocks: [...doc.blocks.slice(0, at), block, ...doc.blocks.slice(at)] };
}

export function insertInColumn(doc: EmailDocument, columnsId: string, column: 0 | 1, type: ColumnChild["type"], at?: number): { doc: EmailDocument; id: string } {
  const child = newBlock(type) as ColumnChild;
  const next = {
    ...doc,
    blocks: doc.blocks.map((top) => {
      if (top.id !== columnsId || top.type !== "columns") return top;
      const columns = top.columns.map((c, i) => {
        if (i !== column) return c;
        const where = at ?? c.blocks.length;
        return { blocks: [...c.blocks.slice(0, where), child, ...c.blocks.slice(where)] };
      }) as typeof top.columns;
      return { ...top, columns };
    }),
  };
  return { doc: next, id: child.id };
}

export function removeBlock(doc: EmailDocument, id: string): EmailDocument {
  const found = findBlock(doc, id);
  if (!found) return doc;
  if (!found.parent) return { ...doc, blocks: doc.blocks.filter((b) => b.id !== id) };
  return updateBlock(doc, found.parent.id, (top) => {
    const t = top as Extract<Block, { type: "columns" }>;
    return { ...t, columns: t.columns.map((c) => ({ blocks: c.blocks.filter((b) => b.id !== id) })) as typeof t.columns };
  });
}

/** Answers the copy's id. */
export function duplicateBlock(doc: EmailDocument, id: string): { doc: EmailDocument; id: string | null } {
  const found = findBlock(doc, id);
  if (!found) return { doc, id: null };
  const copy = cloneBlock(found.block as Block);
  if (!found.parent) return { doc: insertBlock(doc, found.place.index + 1, copy), id: copy.id };
  const next = updateBlock(doc, found.parent.id, (top) => {
    const t = top as Extract<Block, { type: "columns" }>;
    return {
      ...t,
      columns: t.columns.map((c, i) => (i === found.place.column ? { blocks: [...c.blocks.slice(0, found.place.at! + 1), copy as ColumnChild, ...c.blocks.slice(found.place.at! + 1)] } : c)) as typeof t.columns,
    };
  });
  return { doc: next, id: copy.id };
}

export function reorder(doc: EmailDocument, ids: readonly string[]): EmailDocument {
  const byId = new Map(doc.blocks.map((b) => [b.id, b]));
  return { ...doc, blocks: ids.map((id) => byId.get(id)!).filter(Boolean) };
}

export function reorderColumn(doc: EmailDocument, columnsId: string, column: 0 | 1, ids: readonly string[]): EmailDocument {
  return updateBlock(doc, columnsId, (top) => {
    const t = top as Extract<Block, { type: "columns" }>;
    const byId = new Map(t.columns[column].blocks.map((b) => [b.id, b]));
    return { ...t, columns: t.columns.map((c, i) => (i === column ? { blocks: ids.map((x) => byId.get(x)!).filter(Boolean) } : c)) as typeof t.columns };
  });
}

export const DRAG_TYPE = "application/x-growth-block";
export const isBlockType = (v: string): v is BlockType => ["text", "heading", "image", "button", "divider", "spacer", "quote", "columns"].includes(v);

export interface History<D = EmailDocument> {
  doc: D;
  past: D[];
  future: D[];
  /** Typing in one block within a moment is one step to undo. */
  last: { key: string; at: number } | null;
}

const KEEP = 100;
const BURST_MS = 1200;

export const startHistory = <D = EmailDocument>(doc: D): History<D> => ({ doc, past: [], future: [], last: null });

/** A new step, unless it is more typing in the same place as the last one. */
export function record<D>(h: History<D>, doc: D, key?: string, now = Date.now()): History<D> {
  if (doc === h.doc) return h;
  const burst = key && h.last?.key === key && now - h.last.at < BURST_MS;
  return { doc, past: burst ? h.past : [...h.past.slice(-KEEP + 1), h.doc], future: [], last: key ? { key, at: now } : null };
}

export function undo<D>(h: History<D>): History<D> {
  const previous = h.past[h.past.length - 1];
  return previous ? { doc: previous, past: h.past.slice(0, -1), future: [h.doc, ...h.future], last: null } : h;
}

export function redo<D>(h: History<D>): History<D> {
  const following = h.future[0];
  return following ? { doc: following, past: [...h.past, h.doc], future: h.future.slice(1), last: null } : h;
}

function wordsOf(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const n = node as { type?: string; text?: string; content?: unknown; attrs?: { fallback?: string; field?: string } };
  if (n.type === "text" && typeof n.text === "string") return n.text;
  if (n.type === "mergeField") return n.attrs?.fallback || n.attrs?.field || "";
  if (Array.isArray(n.content)) return n.content.map(wordsOf).join(n.type === "doc" ? " " : "");
  return "";
}

export function blockExcerpt(block: AnyBlock, max = 42): string | undefined {
  let words = "";
  if (block.type === "heading" || block.type === "quote") words = (block.content as unknown[]).map(wordsOf).join("");
  else if (block.type === "text") words = wordsOf(block.content);
  else if (block.type === "button") words = block.label;
  else if (block.type === "image") words = block.alt;
  else if (block.type === "referral") words = block.label;
  words = words.replace(/\s+/g, " ").trim();
  if (!words) return undefined;
  return words.length > max ? `${words.slice(0, max - 1).trimEnd()}…` : words;
}

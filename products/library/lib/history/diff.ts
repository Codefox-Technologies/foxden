import type { Node } from "@tiptap/pm/model";
import { diffComm } from "@/lib/doc/diff";
import { isImageSize } from "@/lib/editor/image-size";

/**
 * Compared block by block, then word by word inside a block that changed. A block is a leaf of the tree,
 * so one item edited in a long list marks that item, not the list. Pure, so it runs in the browser
 * (render.ts).
 */

export type BlockOp =
  | { op: "same"; after: Node }
  | { op: "added"; after: Node }
  | { op: "removed"; before: Node }
  | { op: "changed"; before: Node; after: Node };

export type WordOp = { op: "same" | "added" | "removed"; text: string };

function blocksIn(doc: Node): Node[] {
  const out: Node[] = [];
  doc.descendants((node) => {
    if (!node.isTextblock && !(node.isBlock && node.isLeaf)) return true;
    out.push(node);
    return false;
  });
  return out;
}

/**
 * In a run of blocks that differ, a removed and an added block are one block changed when they are the
 * same kind of textblock and share a word, taken in order. Two docs too different for the bounded diff are
 * every block removed, then every block added.
 */
export function diffBlocks(before: Node, after: Node): BlockOp[] {
  const a = blocksIn(before);
  const b = blocksIn(after);
  // How wide an image is drawn (lib/editor/image-size.ts) is no change to what the page says: a resized image is the
  // same block, not one removed and another added.
  const key = (node: Node) => JSON.stringify(node.toJSON(), (k, v: unknown) => (k === "size" && (v === null || isImageSize(v)) ? undefined : v));
  const ops: BlockOp[] = [];
  let i = 0;
  let j = 0;
  const chunks = diffComm(a.map(key), b.map(key));
  if (!chunks) return [...a.map((before) => ({ op: "removed" as const, before })), ...b.map((after) => ({ op: "added" as const, after }))];
  for (const chunk of chunks) {
    if ("common" in chunk) {
      for (let n = 0; n < chunk.common.length; n++) ops.push({ op: "same", after: b[j++]! });
      i += chunk.common.length;
      continue;
    }
    const removed = a.slice(i, (i += chunk.buffer1.length));
    const added = b.slice(j, (j += chunk.buffer2.length));
    let x = 0;
    let y = 0;
    while (x < removed.length || y < added.length) {
      const r = removed[x];
      const n = added[y];
      if (r && n && alike(r, n)) {
        ops.push({ op: "changed", before: r, after: n });
        x++;
        y++;
      } else if (r && !(n && added.slice(y + 1).some((m) => alike(r, m)))) {
        ops.push({ op: "removed", before: r });
        x++;
      } else {
        ops.push({ op: "added", after: n! });
        y++;
      }
    }
  }
  return ops;
}

/** Two blocks that read as one edited: the same kind of textblock, short enough to diff, with a word in common. */
function alike(r: Node, n: Node): boolean {
  if (!r.isTextblock || r.type !== n.type) return false;
  const [was, now] = [r.textContent, n.textContent];
  return was.length <= MAX_WORD_DIFF && now.length <= MAX_WORD_DIFF && sharesWords(diffWords(was, now));
}

/** Words and the white space between them, both kept, so the tokens join back into the text. */
const tokens = (text: string) => text.split(/(\s+)/).filter(Boolean);

export function diffWords(before: string, after: string): WordOp[] {
  const out: WordOp[] = [];
  const push = (op: WordOp["op"], parts: string[]) => {
    const text = parts.join("");
    if (!text) return;
    const last = out[out.length - 1];
    if (last?.op === op) last.text += text;
    else out.push({ op, text });
  };
  const chunks = diffComm(tokens(before), tokens(after)) ?? [{ buffer1: [before], buffer2: [after] }];
  for (const chunk of chunks) {
    if ("common" in chunk) push("same", chunk.common);
    else {
      push("removed", chunk.buffer1);
      push("added", chunk.buffer2);
    }
  }
  return out;
}

/** Past this many characters a side, a changed block is shown removed and added whole: a word diff of it costs more than it tells. */
export const MAX_WORD_DIFF = 20_000;

/** Whether a word diff says something: a word in common. Otherwise the block reads better as replaced. */
export const sharesWords = (words: WordOp[]) => words.some((w) => w.op === "same" && w.text.trim() !== "");

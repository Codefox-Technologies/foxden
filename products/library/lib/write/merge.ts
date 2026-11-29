/**
 * The three-way merge of an outside write into a live doc (design §6.5 point 4), block by block.
 *
 * The three texts (the session's base version, the live doc as markdown, the incoming write) are
 * each read through the codec into top-level blocks, and diff3 (lib/doc/diff.ts) merges the three block lists.
 * A block equals another when it says the same thing the same way (`blockKey`): its ProseMirror
 * JSON, less the attributes that only say where it sits. An empty paragraph is no block at all:
 * markdown cannot hold one, so the codec neither writes one nor reads one back, and a live doc's
 * empty paragraphs (Enter pressed twice) never shift a block or make a clean merge clash.
 *
 * Its rules are GNU diff3's, as git's are for lines: a change on one side merges; the same change on
 * both merges once; changes on both sides to the same blocks, or to blocks next to each other, or
 * two insertions at one point, clash. Each clash keeps the live side in the merged doc and records
 * all three sides, so nothing anyone typed is dropped and nothing is applied blind. Three docs too
 * different to diff in bounded time (the diff's budget) are one clash, the whole doc: the merge runs
 * under the page lock, so it must never take long.
 */
import { diff3Merge } from "@/lib/doc/diff";
import type { Node } from "@tiptap/pm/model";
import { blockKey, docToMarkdown, markdownToDoc, schema } from "@/lib/doc/codec";

/** A paragraph with nothing in it: what the codec skips when it writes markdown. */
export function isEmptyParagraph(node: Node): boolean {
  return node.type.name === "paragraph" && node.childCount === 0;
}

/** A doc's top-level blocks, empty paragraphs left out. An empty doc has none. */
export function blocksOf(md: string): Node[] {
  const blocks: Node[] = [];
  markdownToDoc(md).forEach((n) => {
    if (!isEmptyParagraph(n)) blocks.push(n);
  });
  return blocks;
}

/** Whether two block lists say the same thing, block for block. */
export function sameBlocks(a: readonly Node[], b: readonly Node[]): boolean {
  return a.length === b.length && a.every((n, i) => blockKey(n) === blockKey(b[i]!));
}

export function markdownOf(blocks: readonly Node[]): string {
  return docToMarkdown(schema.topNodeType.create(null, blocks as Node[]));
}

/** `md` as the codec writes it: what a live doc loaded from `md` reads back as. */
export function normalise(md: string): string {
  return markdownOf(blocksOf(md));
}

/** A passage where the live doc and the write disagree, as markdown on each side. */
export interface MergeClash {
  /** Blocks [from, to) of the merged doc: where the live side sits. */
  from: number;
  to: number;
  base: string;
  live: string;
  incoming: string;
}

export interface Merged {
  /** The merged doc's blocks: every clean change from both sides, and the live side of each clash. */
  blocks: Node[];
  markdown: string;
  clashes: MergeClash[];
}

export function mergeBlocks(base: string, live: string, incoming: string): Merged {
  const byKey = new Map<string, Node>();
  const keys = (blocks: Node[]) =>
    blocks.map((n) => {
      const key = blockKey(n);
      byKey.set(key, n);
      return key;
    });
  const nodes = (ks: readonly string[]) => ks.map((k) => byKey.get(k)!);

  // Keyed live last, so a block the live doc shares with the others comes out as the live doc has it.
  const incomingKeys = keys(blocksOf(incoming));
  const baseKeys = keys(blocksOf(base));
  const liveKeys = keys(blocksOf(live));
  const regions = diff3Merge(liveKeys, baseKeys, incomingKeys) ?? [{ conflict: { a: liveKeys, o: baseKeys, b: incomingKeys } }];
  const blocks: Node[] = [];
  const clashes: MergeClash[] = [];
  for (const region of regions) {
    if ("ok" in region) {
      blocks.push(...nodes(region.ok));
      continue;
    }
    const { a, o, b } = region.conflict;
    clashes.push({ from: blocks.length, to: blocks.length + a.length, base: markdownOf(nodes(o)), live: markdownOf(nodes(a)), incoming: markdownOf(nodes(b)) });
    blocks.push(...nodes(a));
  }
  return { blocks, markdown: markdownOf(blocks), clashes };
}

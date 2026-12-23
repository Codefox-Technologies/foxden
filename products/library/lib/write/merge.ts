/**
 * Changes on both sides to the same blocks, or to blocks next to each other, clash, as in GNU diff3. An
 * empty paragraph is no block: markdown cannot hold one, so counting it would shift blocks and make a
 * clean merge clash. A clash keeps the live side and records all three. Past the diff's budget the whole
 * doc is one clash, since the merge runs under the page lock.
 */
import { diff3Merge } from "@/lib/doc/diff";
import type { Node } from "@tiptap/pm/model";
import { blockKey, docToMarkdown, markdownToDoc, schema } from "@/lib/doc/codec";

/** A paragraph with nothing in it: what the codec skips when it writes markdown. */
function isEmptyParagraph(node: Node): boolean {
  return node.type.name === "paragraph" && node.childCount === 0;
}

export function blocksOf(md: string): Node[] {
  const blocks: Node[] = [];
  markdownToDoc(md).forEach((n) => {
    if (!isEmptyParagraph(n)) blocks.push(n);
  });
  return blocks;
}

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

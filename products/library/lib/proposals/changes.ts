/**
 * A proposal's changes, and what accepting some of them makes (design §6.7). Pure, on
 * the server.
 *
 * - **A change is a run of top-level blocks** (`changesBetween`): the base and the proposed doc are read
 *   through the codec into top-level blocks, as the write path's merge reads them (lib/write/merge.ts), and
 *   each run where they differ is one change: the base's blocks [from, to) and what the proposal puts
 *   there. That is what the block merge applies exactly, so one word in a 50-row table is the whole table
 *   (the review's word diff keeps it readable). A run that changes as many blocks as it had, block for
 *   block (edits inside neighbouring paragraphs), is a change per block, so each can be accepted or turned
 *   down on its own. Two docs too different to diff in bounded time are one change, the whole doc.
 * - **A change is known by its hash** (`changeHash`): the SHA-256 of where it sits and both its sides, which
 *   is what a reviewer is shown. A suggestion revised after they looked no longer has it.
 * - **Accepting** (`applyAccepted`): the accepted changes are applied to the base, and the page's own edits
 *   since the base (the base to the current version) are merged with them by GNU diff3's rule, as an outside
 *   write merges into a live doc: an edit on one side is taken, the same edit on both is taken once, and
 *   edits on both sides to the same blocks, or to blocks next to each other, conflict. A conflict is
 *   settled only by a decision for it (the suggestion, the page's text, or the reviewer's own); without one
 *   nothing is applied, and the conflict is answered with both its sides.
 */
import { createHash } from "node:crypto";
import type { Node } from "@tiptap/pm/model";
import { blockKey } from "@/lib/doc/codec";
import { diffComm } from "@/lib/doc/diff";
import type { PreviewOp } from "@/lib/db/schema";
import { diffWords, MAX_WORD_DIFF } from "@/lib/history/diff";
import { blocksOf, markdownOf } from "@/lib/write/merge";
import { printOf, type ChangePlace } from "./place";

export interface Change extends ChangePlace {
  /** Its place among the proposal's changes, in the doc's order, from 1. */
  number: number;
  /** The base's blocks [baseFrom, baseTo) it replaces: empty for an insertion. */
  baseFrom: number;
  baseTo: number;
  baseMarkdown: string;
  proposedMarkdown: string;
  hash: string;
  /** The short word diff drawn beside the passage in a live doc. */
  preview: PreviewOp[];
  /** What it puts in the base's place. */
  blocks: Node[];
}

export interface Diffed {
  base: Node[];
  changes: Change[];
}

/** The SHA-256 of what a reviewer is shown of a change: where it sits in its base, and both its sides. */
export function changeHash(c: { baseFrom: number; baseTo: number; baseMarkdown: string; proposedMarkdown: string }): string {
  return createHash("sha256").update(JSON.stringify([c.baseFrom, c.baseTo, c.baseMarkdown, c.proposedMarkdown])).digest("hex");
}

/** A run of blocks as plain text, block by block, and a list's items or a table's cells apart within one. */
const textOf = (blocks: readonly Node[]) => blocks.map((b) => b.textBetween(0, b.content.size, "\n")).join("\n\n");

/** Kept of a run both sides share in a preview, either side of what changed. */
const CONTEXT = 40;
/** The most text a preview holds. */
const PREVIEW_MAX = 600;

/**
 * A change's word diff, short enough to draw beside the passage: the runs both sides share cut to their
 * last and first few words, and the whole cut at `PREVIEW_MAX` characters.
 */
export function previewOf(before: string, after: string): PreviewOp[] {
  const words =
    before.length > MAX_WORD_DIFF || after.length > MAX_WORD_DIFF
      ? [{ op: "removed" as const, text: before.slice(0, PREVIEW_MAX) }, { op: "added" as const, text: after.slice(0, PREVIEW_MAX) }].filter((w) => w.text)
      : diffWords(before, after);
  const out: PreviewOp[] = [];
  let length = 0;
  words.forEach((w, i) => {
    if (length >= PREVIEW_MAX) return;
    let text = w.text;
    if (w.op === "same") {
      const first = i === 0;
      const last = i === words.length - 1;
      if (first && text.length > CONTEXT) text = `…${text.slice(-CONTEXT)}`;
      else if (last && text.length > CONTEXT) text = `${text.slice(0, CONTEXT)}…`;
      else if (!first && !last && text.length > 2 * CONTEXT) text = `${text.slice(0, CONTEXT)} … ${text.slice(-CONTEXT)}`;
    }
    if (length + text.length > PREVIEW_MAX) text = `${text.slice(0, PREVIEW_MAX - length)}…`;
    length += text.length;
    out.push({ op: w.op, text });
  });
  return out;
}

/** The changes from `base` to `proposed`, in the doc's order. None when they say the same thing. */
export function changesBetween(base: string, proposed: string): Diffed {
  const a = blocksOf(base);
  const b = blocksOf(proposed);
  const chunks = diffComm(a.map(blockKey), b.map(blockKey)) ?? (a.length + b.length ? [{ buffer1: a.map(blockKey), buffer2: b.map(blockKey) }] : []);
  const changes: Change[] = [];
  let i = 0;
  let j = 0;
  for (const chunk of chunks) {
    if ("common" in chunk) {
      i += chunk.common.length;
      j += chunk.common.length;
      continue;
    }
    const was = a.slice(i, i + chunk.buffer1.length);
    const now = b.slice(j, j + chunk.buffer2.length);
    // Block for block (each block edited in its place): one change each. Anything else is one change for the run.
    const runs = was.length > 1 && was.length === now.length ? was.map((_, k) => [k, k + 1] as const) : [[0, was.length] as const];
    for (const [from, to] of runs) {
      const base = was.slice(from, to);
      const put = runs.length > 1 ? now.slice(from, to) : now;
      const at = { baseFrom: i + from, baseTo: i + to, baseMarkdown: markdownOf(base), proposedMarkdown: markdownOf(put) };
      changes.push({
        number: changes.length + 1,
        ...at,
        hash: changeHash(at),
        prints: base.map(printOf),
        before: at.baseFrom > 0 ? printOf(a[at.baseFrom - 1]!) : null,
        after: at.baseTo < a.length ? printOf(a[at.baseTo]!) : null,
        preview: previewOf(textOf(base), textOf(put)),
        blocks: put,
      });
    }
    i += chunk.buffer1.length;
    j += chunk.buffer2.length;
  }
  return { base: a, changes };
}

/** A conflict between accepted changes and the page's own edits since the base: its blocks on each side, as markdown. */
export interface Conflict {
  /** The accepted changes it holds (numbers). */
  changes: number[];
  base: string;
  page: string;
  suggestion: string;
}

/** An accepted change, and how a conflict it is in is settled: its suggestion, or the reviewer's own text. */
export interface Accepting {
  number: number;
  resolution?: "suggestion" | "edit";
  /** The reviewer's text for the conflict, with `edit`. */
  markdown?: string;
}

export type Applied = { ok: true; markdown: string } | { ok: false; conflicts: Conflict[] };

/** An edit to the base: its blocks [from, to) become `blocks`. */
interface Edit {
  side: "page" | "suggestion";
  from: number;
  to: number;
  blocks: Node[];
  change?: Accepting;
  /** A page edit that is only this suggestion's own accepted changes, already on the page: it never conflicts with, or glues to, a change beside it. */
  own?: boolean;
}

/**
 * The page's own edits from the base to `current`; the whole doc, past the diff's budget. An edit that is nothing but
 * changes of this suggestion already accepted (`settled`, by number) is marked `own`: accepting one change must not
 * make the suggestion's other, independent changes conflict with the page.
 */
function pageEdits(diffed: Diffed, current: string, settled: readonly number[] = []): Edit[] {
  const base = diffed.base;
  const now = blocksOf(current);
  const chunks = diffComm(base.map(blockKey), now.map(blockKey));
  if (!chunks) return [{ side: "page", from: 0, to: base.length, blocks: now }];
  const edits: Edit[] = [];
  let i = 0;
  let j = 0;
  for (const chunk of chunks) {
    if ("common" in chunk) {
      i += chunk.common.length;
      j += chunk.common.length;
      continue;
    }
    const edit: Edit = { side: "page", from: i, to: i + chunk.buffer1.length, blocks: now.slice(j, j + chunk.buffer2.length) };
    const mine = diffed.changes
      .filter((c) => settled.includes(c.number) && c.baseFrom >= edit.from && c.baseTo <= edit.to)
      .map((c): Edit => ({ side: "suggestion", from: c.baseFrom, to: c.baseTo, blocks: c.blocks }));
    if (mine.length && same(span(base, edit.from, edit.to, mine), edit.blocks)) edit.own = true;
    edits.push(edit);
    i += chunk.buffer1.length;
    j += chunk.buffer2.length;
  }
  return edits;
}

/** The base's blocks [start, end) with one side's edits inside them applied. */
function span(base: Node[], start: number, end: number, edits: Edit[]): Node[] {
  const out: Node[] = [];
  let at = start;
  for (const e of edits) {
    out.push(...base.slice(at, e.from), ...e.blocks);
    at = e.to;
  }
  out.push(...base.slice(at, end));
  return out;
}

const same = (a: Node[], b: Node[]) => a.length === b.length && a.every((n, i) => blockKey(n) === blockKey(b[i]!));

function merge(base: Node[], page: Edit[], accepted: Edit[]): Applied {
  // Sorted by where they start in the base, the page's first at a tie (a stable sort, as diff3Merge's).
  const all = [...page, ...accepted].sort((x, y) => x.from - y.from);
  const out: Node[] = [];
  const conflicts: Conflict[] = [];
  let at = 0;
  const region0 = (a: number, b: number) => all.slice(a, b);
  for (let i = 0; i < all.length; ) {
    // A region: this edit, and each later one that starts inside it or where it ends. The page's own edits never touch;
    // a suggestion's may (one block each, side by side), and `span` applies them in turn.
    const start = all[i]!.from;
    let end = all[i]!.to;
    let j = i + 1;
    // Touching (starting where the region ends) only counts when neither side is the suggestion's own, already accepted, edit.
    const ownAtEnd = () => region0(i, j).some((e) => e.own && e.to === end);
    for (; j < all.length && (all[j]!.from < end || (all[j]!.from === end && !all[j]!.own && !ownAtEnd())); j++) end = Math.max(end, all[j]!.to);
    const region = all.slice(i, j);
    out.push(...base.slice(at, start));
    const ours = region.filter((e) => e.side === "page");
    const theirs = region.filter((e) => e.side === "suggestion");
    const [pageSide, suggested] = [span(base, start, end, ours), span(base, start, end, theirs)];
    if (theirs.length === 0) out.push(...pageSide);
    else if (ours.length === 0 || same(pageSide, suggested)) out.push(...suggested);
    else {
      const settled = theirs.map((e) => e.change!);
      const edit = settled.find((c) => c.resolution === "edit");
      if (edit) out.push(...blocksOf(edit.markdown ?? ""));
      else if (settled.every((c) => c.resolution === "suggestion")) out.push(...suggested);
      else {
        conflicts.push({ changes: settled.map((c) => c.number), base: markdownOf(base.slice(start, end)), page: markdownOf(pageSide), suggestion: markdownOf(suggested) });
        out.push(...pageSide);
      }
    }
    at = end;
    i = j;
  }
  out.push(...base.slice(at));
  return conflicts.length ? { ok: false, conflicts } : { ok: true, markdown: markdownOf(out) };
}

/**
 * The page as it is (`current`) with the accepted changes applied, each change's own edit merged with the
 * page's edits since the base. A change whose blocks the page has also changed, or changed beside, is a
 * conflict: settled by its `resolution`, else answered (nothing applied). With the base still current,
 * this is the base with the accepted changes. `settled` are the suggestion's changes accepted earlier, already in `current`.
 */
export function applyAccepted(diffed: Diffed, current: string, accepting: readonly Accepting[], settled: readonly number[] = []): Applied {
  const byNumber = new Map(diffed.changes.map((c) => [c.number, c]));
  const accepted = accepting.map((a): Edit => {
    const c = byNumber.get(a.number);
    if (!c) throw new Error(`no change ${a.number}`);
    return { side: "suggestion", from: c.baseFrom, to: c.baseTo, blocks: c.blocks, change: a };
  });
  return merge(diffed.base, pageEdits(diffed, current, settled), accepted);
}

/** Each change that would conflict with the page's edits since the base if it alone were accepted, with its conflict. */
export function conflictsOf(diffed: Diffed, current: string, numbers: readonly number[], settled: readonly number[] = []): Map<number, Conflict> {
  const page = pageEdits(diffed, current, settled);
  const out = new Map<number, Conflict>();
  if (page.length === 0) return out;
  for (const n of numbers) {
    const c = diffed.changes.find((x) => x.number === n);
    if (!c) continue;
    const merged = merge(diffed.base, page, [{ side: "suggestion", from: c.baseFrom, to: c.baseTo, blocks: c.blocks, change: { number: n } }]);
    if (!merged.ok) out.set(n, merged.conflicts[0]!);
  }
  return out;
}

/** What changed between two versions of a text, word by word, for Vulpes
 * page versions and Corsac document versions. No DOM and no React.
 *
 * The text is read as blocks (paragraphs, split on blank lines) and the
 * blocks are compared first, so an unchanged clause costs nothing. A block
 * that changed is compared with the most similar block it replaced, word by
 * word. A block that moved is reported honestly as deleted where it was and
 * inserted where it is: guessing at moves would mark text as unchanged that a
 * reader must still check. Whitespace is ignored by default (two spaces for
 * one is not a change worth reading), except a line break inside a block.
 *
 * Myers' O(ND) algorithm finds the shortest edit; past MAX_EDITS edits in one
 * comparison the block is reported as replaced whole, so a rewritten
 * document cannot make the comparison quadratic. */

export type DiffKind = 'equal' | 'insert' | 'delete';
export interface DiffPart { kind: DiffKind; text: string }
/** A block is unchanged, wholly new, wholly gone, or changed word by word. */
export interface DiffBlock { kind: DiffKind | 'change'; parts: DiffPart[] }
export interface DiffOptions {
  /** `ignore` (the default) treats any run of spaces as any other, but never a line break as a space; `exact` compares every character. */
  whitespace?: 'ignore' | 'exact';
}
export interface DiffSummary { inserted: number; deleted: number; changedBlocks: number }

const MAX_EDITS = 4000;
/** Words keep inner apostrophes, hyphens and decimal points; any other mark is a token of its own. */
const TOKEN = /\s+|[\p{L}\p{N}\p{M}]+(?:['’.\-][\p{L}\p{N}\p{M}]+)*|[^\s]/gu;
const SPACE = /^\s+$/;

export function tokens(text: string): string[] {
  return text.match(TOKEN) ?? [];
}

/** Paragraphs: text between blank lines, without their surrounding blank space. */
export function blocks(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/).map(block => block.replace(/^\n+|\s+$/g, '')).filter(block => block.trim() !== '');
}

type Op = [DiffKind, number, number];
/** The shortest edit from `a` to `b` as equal, delete and insert steps (indices into a and b), or null past `limit` edits. */
export function editScript<T>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean, limit = MAX_EDITS): Op[] | null {
  const n = a.length, m = b.length;
  const ops: Op[] = [];
  // Common ends need no search, and most versions differ only in the middle.
  let head = 0;
  while (head < n && head < m && same(a[head]!, b[head]!)) head++;
  let tail = 0;
  while (tail < n - head && tail < m - head && same(a[n - 1 - tail]!, b[m - 1 - tail]!)) tail++;
  const an = n - head - tail, bm = m - head - tail;
  const max = Math.min(an + bm, limit);
  const v = new Int32Array(2 * max + 3);
  const at = (k: number) => k + max + 1;
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[at(k - 1)]! < v[at(k + 1)]!) ? v[at(k + 1)]! : v[at(k - 1)]! + 1;
      let y = x - k;
      while (x < an && y < bm && same(a[head + x]!, b[head + y]!)) { x++; y++; }
      v[at(k)] = x;
      if (x >= an && y >= bm) { found = d; break; }
    }
    trace.push(v.slice(at(-d), at(d) + 1));
  }
  if (found < 0) return null;
  const middle: Op[] = [];
  let x = an, y = bm;
  for (let d = found; d > 0; d--) {
    const previous = trace[d - 1]!;
    const was = (k: number) => previous[k + d - 1]!;
    const k = x - y;
    const down = k === -d || (k !== d && was(k - 1) < was(k + 1));
    const fromK = down ? k + 1 : k - 1;
    const fromX = was(fromK), fromY = fromX - fromK;
    const snakeX = down ? fromX : fromX + 1;
    while (x > snakeX) { x--; y--; middle.push(['equal', head + x, head + y]); }
    if (down) middle.push(['insert', head + fromX, head + fromY]);
    else middle.push(['delete', head + fromX, head + fromY]);
    x = fromX; y = fromY;
  }
  while (x > 0 && y > 0) { x--; y--; middle.push(['equal', head + x, head + y]); }
  for (let i = 0; i < head; i++) ops.push(['equal', i, i]);
  ops.push(...middle.reverse());
  for (let i = 0; i < tail; i++) ops.push(['equal', n - tail + i, m - tail + i]);
  return ops;
}

function sameToken(whitespace: DiffOptions['whitespace']) {
  return (x: string, y: string) => x === y || (whitespace !== 'exact' && SPACE.test(x) && SPACE.test(y) && x.includes('\n') === y.includes('\n'));
}

function push(parts: DiffPart[], kind: DiffKind, text: string) {
  const last = parts.at(-1);
  if (last && last.kind === kind) last.text += text;
  else if (text) parts.push({ kind, text });
}

/** Reads each changed stretch as one deletion then one insertion. Spaces
 * between two changes join them, so "the quick" to "a slow" reads as one
 * replacement rather than two interleaved ones. A stretch that only removes
 * (or only adds) keeps its spaces unmarked: absorbing them would invent an
 * insertion of a space. */
function tidy(parts: readonly DiffPart[]): DiffPart[] {
  const out: DiffPart[] = [];
  let i = 0;
  while (i < parts.length) {
    if (parts[i]!.kind === 'equal') { push(out, 'equal', parts[i]!.text); i++; continue; }
    // A stretch: changes, possibly joined by space-only equal parts.
    let end = i;
    while (end < parts.length && (parts[end]!.kind !== 'equal' || (SPACE.test(parts[end]!.text) && end + 1 < parts.length && parts[end + 1]!.kind !== 'equal'))) end++;
    const stretch = parts.slice(i, end);
    if (stretch.some(part => part.kind === 'delete') && stretch.some(part => part.kind === 'insert')) {
      push(out, 'delete', stretch.filter(part => part.kind !== 'insert').map(part => part.text).join(''));
      push(out, 'insert', stretch.filter(part => part.kind !== 'delete').map(part => part.text).join(''));
    } else for (const part of stretch) push(out, part.kind, part.text);
    i = end;
  }
  return out;
}

/** One block, word by word. Unchanged text is given as it reads now. */
export function diffWords(before: string, after: string, options: DiffOptions = {}): DiffPart[] {
  const a = tokens(before), b = tokens(after);
  const script = editScript(a, b, sameToken(options.whitespace));
  if (!script) return tidy([{ kind: 'delete', text: before }, { kind: 'insert', text: after }]);
  const parts: DiffPart[] = [];
  for (const [kind, i, j] of script) push(parts, kind, kind === 'delete' ? a[i]! : b[j]!);
  return tidy(parts);
}

const normal = (block: string, whitespace: DiffOptions['whitespace']) => whitespace === 'exact' ? block : block.replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n');
/** Words and numbers; spaces and punctuation are not counted. */
const wordsOf = (text: string) => tokens(text).filter(token => /[\p{L}\p{N}]/u.test(token));

/** Shared words over all words (Dice), the test for "this block was edited, not replaced". */
export function similarity(before: string, after: string): number {
  const a = wordsOf(before.toLocaleLowerCase()), b = wordsOf(after.toLocaleLowerCase());
  if (!a.length && !b.length) return 1;
  const counts = new Map<string, number>();
  for (const word of a) counts.set(word, (counts.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of b) { const c = counts.get(word) ?? 0; if (c > 0) { shared++; counts.set(word, c - 1); } }
  return (2 * shared) / (a.length + b.length);
}

/** The whole comparison: blocks first, then words inside each block that was edited. */
export function diffText(before: string, after: string, options: DiffOptions = {}): DiffBlock[] {
  const a = blocks(before), b = blocks(after);
  const na = a.map(block => normal(block, options.whitespace)), nb = b.map(block => normal(block, options.whitespace));
  const script = editScript(na, nb, (x, y) => x === y) ?? [...a.map((_, i): Op => ['delete', i, 0]), ...b.map((_, j): Op => ['insert', 0, j])];
  const out: DiffBlock[] = [];
  let gone: number[] = [], come: number[] = [];
  const settle = () => {
    // Pair each removed block with the next similar new one, in reading order.
    let from = 0, j = 0;
    for (const i of gone) {
      // Edits sit near what they replace; looking a few blocks ahead keeps a rewrite linear.
      const match = come.findIndex((index, k) => k >= j && k < j + 8 && similarity(a[i]!, b[index]!) >= 0.5);
      if (match < 0) continue;
      for (const index of gone.slice(from, gone.indexOf(i))) out.push({ kind: 'delete', parts: [{ kind: 'delete', text: a[index]! }] });
      for (const index of come.slice(j, match)) out.push({ kind: 'insert', parts: [{ kind: 'insert', text: b[index]! }] });
      out.push({ kind: 'change', parts: diffWords(a[i]!, b[come[match]!]!, options) });
      from = gone.indexOf(i) + 1;
      j = match + 1;
    }
    for (const index of gone.slice(from)) out.push({ kind: 'delete', parts: [{ kind: 'delete', text: a[index]! }] });
    for (const index of come.slice(j)) out.push({ kind: 'insert', parts: [{ kind: 'insert', text: b[index]! }] });
    gone = []; come = [];
  };
  for (const [kind, i, j] of script) {
    if (kind === 'delete') gone.push(i);
    else if (kind === 'insert') come.push(j);
    else { settle(); out.push({ kind: 'equal', parts: [{ kind: 'equal', text: b[j]! }] }); }
  }
  settle();
  // A changed block whose words all survived (whitespace only) reads as unchanged.
  return out.map(block => block.kind === 'change' && block.parts.every(part => part.kind === 'equal') ? { kind: 'equal', parts: block.parts } : block);
}

/** One side of a comparison: the earlier text keeps deletions, the later keeps insertions. */
export function sideOf(parts: readonly DiffPart[], side: 'before' | 'after'): DiffPart[] {
  return parts.filter(part => part.kind === 'equal' || part.kind === (side === 'before' ? 'delete' : 'insert'));
}

/** Words added and removed, and how many blocks changed at all. */
export function diffSummary(diff: readonly DiffBlock[]): DiffSummary {
  let inserted = 0, deleted = 0, changedBlocks = 0;
  for (const block of diff) {
    if (block.kind !== 'equal') changedBlocks++;
    for (const part of block.parts) {
      if (part.kind === 'insert') inserted += wordsOf(part.text).length;
      if (part.kind === 'delete') deleted += wordsOf(part.text).length;
    }
  }
  return { inserted, deleted, changedBlocks };
}

/** Unchanged runs longer than `context` on each side of a change fold away; returns the folded ranges as [start, end) block indices. */
export function foldedRuns(diff: readonly DiffBlock[], context = 2): [number, number][] {
  const runs: [number, number][] = [];
  let start = -1;
  const close = (end: number) => {
    if (start < 0) return;
    const from = start === 0 ? 0 : start + context, to = end === diff.length ? end : end - context;
    if (to - from > 1) runs.push([from, to]);
    start = -1;
  };
  diff.forEach((block, i) => { if (block.kind === 'equal') { if (start < 0) start = i; } else close(i); });
  close(diff.length);
  return runs;
}

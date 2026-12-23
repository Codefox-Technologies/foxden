/**
 * Client-safe. Blocks nested in a columns block or a personalised block are blocks of their own and say which one
 * they sit in. A block out of place among the blocks that stayed, or in another container, is moved.
 */

export type BlockObj = { id: string; type: string } & Record<string, unknown>;
type Plain = Record<string, unknown>;
export interface DiffDocument {
  blocks: BlockObj[];
  settings?: Plain;
  head?: Plain;
}

const isPlain = (v: unknown): v is Plain => typeof v === "object" && v !== null && !Array.isArray(v);

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isPlain(a)) {
    if (!isPlain(b)) return false;
    const ka = Object.keys(a).filter((k) => a[k] !== undefined);
    const kb = Object.keys(b).filter((k) => b[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
}

export interface Place {
  /** "top", or the block it sits in and the part: "columns 3 (column 2)", "personalise 4 (yes)". */
  in: string;
  position: number;
}

export interface FieldChange {
  field: string;
  from: unknown;
  to: unknown;
}

export interface DocumentDiff {
  same: boolean;
  blocks: {
    added: Array<{ id: string; type: string; at: Place }>;
    removed: Array<{ id: string; type: string; was: Place }>;
    moved: Array<{ id: string; type: string; from: Place; to: Place }>;
    changed: Array<{ id: string; type: string; fields: FieldChange[] }>;
  };
  settings: FieldChange[];
  head?: FieldChange[];
}

interface Flat {
  block: BlockObj;
  container: string;
  index: number;
}

const short = (v: unknown): unknown => {
  if (v === undefined) return null;
  const s = JSON.stringify(v);
  return s !== undefined && s.length > 1500 ? `${s.slice(0, 1500)}...` : v;
};

function flatten(blocks: BlockObj[], container = "top", out = new Map<string, Flat>()): Map<string, Flat> {
  for (const [index, block] of blocks.entries()) {
    out.set(block.id, { block, container, index });
    if (block.type === "columns" && Array.isArray(block.columns)) (block.columns as Array<{ blocks?: BlockObj[] }>).forEach((c, i) => Array.isArray(c?.blocks) && flatten(c.blocks, `${block.type} ${block.id} (column ${i + 1})`, out));
    if (block.type === "personalise") for (const slot of ["yes", "no"] as const) if (Array.isArray(block[slot])) flatten(block[slot] as BlockObj[], `${block.type} ${block.id} (${slot})`, out);
  }
  return out;
}

function ownFields(b: BlockObj): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(b)) {
    if (k === "id" || k === "type" || v === undefined) continue;
    if (b.type === "columns" && k === "columns" && Array.isArray(v)) out[k] = `${v.length} columns`;
    else if (b.type === "personalise" && (k === "yes" || k === "no")) continue;
    else out[k] = v;
  }
  return out;
}

const place = (f: Flat): Place => ({ in: f.container, position: f.index + 1 });

function outOfOrder(oldIndexes: number[]): Set<number> {
  // Longest increasing subsequence by patience sorting; what is not in it was moved.
  const tails: number[] = [];
  const prev: number[] = new Array(oldIndexes.length).fill(-1);
  oldIndexes.forEach((v, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (oldIndexes[tails[mid]!]! < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1]!;
    tails[lo] = i;
  });
  const keep = new Set<number>();
  for (let i = tails.length ? tails[tails.length - 1]! : -1; i >= 0; i = prev[i]!) keep.add(i);
  return new Set(oldIndexes.map((_, i) => i).filter((i) => !keep.has(i)));
}

function fieldChanges(a: Record<string, unknown> | undefined, b: Record<string, unknown> | undefined, deep = false): FieldChange[] {
  const x = a ?? {};
  const y = b ?? {};
  const keys = [...new Set([...Object.keys(x), ...Object.keys(y)])].sort();
  const out: FieldChange[] = [];
  for (const k of keys) {
    const from = x[k];
    const to = y[k];
    if (from === undefined && to === undefined) continue;
    if (deep && isPlain(from) && isPlain(to)) {
      // "footer.why", not the whole footer.
      for (const inner of fieldChanges(from, to, true)) out.push({ ...inner, field: `${k}.${inner.field}` });
    } else if (!deepEqual(from, to)) out.push({ field: k, from: short(from), to: short(to) });
  }
  return out;
}

export function diffDocuments(before: DiffDocument, after: DiffDocument): DocumentDiff {
  const a = flatten(before.blocks);
  const b = flatten(after.blocks);
  const added: DocumentDiff["blocks"]["added"] = [];
  const removed: DocumentDiff["blocks"]["removed"] = [];
  const moved: DocumentDiff["blocks"]["moved"] = [];
  const changed: DocumentDiff["blocks"]["changed"] = [];

  for (const [id, f] of b) if (!a.has(id)) added.push({ id, type: f.block.type, at: place(f) });
  for (const [id, f] of a) if (!b.has(id)) removed.push({ id, type: f.block.type, was: place(f) });

  const stayed = [...b.keys()].filter((id) => a.has(id));
  const movedIds = new Set<string>();
  for (const id of stayed) if (a.get(id)!.container !== b.get(id)!.container) movedIds.add(id);
  const byContainer = new Map<string, string[]>();
  for (const id of stayed) {
    const c = b.get(id)!.container;
    if (a.get(id)!.container === c) byContainer.set(c, [...(byContainer.get(c) ?? []), id]);
  }
  for (const ids of byContainer.values()) {
    const olds = ids.map((id) => a.get(id)!.index);
    for (const i of outOfOrder(olds)) movedIds.add(ids[i]!);
  }
  for (const id of stayed) if (movedIds.has(id)) moved.push({ id, type: b.get(id)!.block.type, from: place(a.get(id)!), to: place(b.get(id)!) });

  for (const id of stayed) {
    const x = a.get(id)!.block;
    const y = b.get(id)!.block;
    const fields = fieldChanges(ownFields(x), ownFields(y));
    if (x.type !== y.type) fields.unshift({ field: "type", from: x.type, to: y.type });
    if (fields.length) changed.push({ id, type: y.type, fields });
  }

  const settings = fieldChanges(before.settings, after.settings, true);
  const head = before.head !== undefined || after.head !== undefined ? fieldChanges(before.head, after.head, true) : undefined;
  const same = !added.length && !removed.length && !moved.length && !changed.length && !settings.length && !(head?.length);
  return { same, blocks: { added, removed, moved, changed }, settings, ...(head ? { head } : {}) };
}

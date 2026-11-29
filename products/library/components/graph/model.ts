/**
 * The graph as the screens think about it (design §7.4), built once from a payload
 * (`lib/graph/payload.ts`) and never from anything else, so nothing drawn can know more than the
 * server sent (§7.5). Pure: no DOM, no WebGL; `model.test.ts` holds it.
 *
 * Nodes keep the payload's tree order, in which every page's subtree is one contiguous run
 * (`end[i]` is where page i's run stops), so a branch filter and a cluster's members are ranges.
 */
import type { GraphPayload, GraphSpace, SuitePayload } from "@/lib/graph/payload";
import { slotColour, slotShape } from "./palette";

export interface GraphModel {
  payload: GraphPayload;
  n: number;
  /** Where each page's subtree ends (exclusive). */
  end: Int32Array;
  /** Children of each page, and each space's top level. */
  children: number[][];
  roots: number[][];
  /** Distinct pages each page links to or from (both directions, merged). */
  degree: Int32Array;
  /** Edges merged per pair of pages: what is drawn. `types` are the payload's type indexes on that pair. */
  pairs: Array<{ a: number; b: number; from: number; types: number[]; since: number; weight: number }>;
  /** For each page, the pairs it is in. */
  incident: number[][];
  /** Pages that link to nothing and that nothing links to (the tray), folders left out: a folder is its cluster; and a rendition, which its doc carries (H8). */
  unlinked: boolean[];
  /** The records pages link to in Fennec, Arctic and Corsac, once the suite layer has come (`withSuite`). */
  suite?: SuiteModel;
}

export function buildModel(payload: GraphPayload): GraphModel {
  const nodes = payload.nodes;
  const n = nodes.id.length;
  const children: number[][] = Array.from({ length: n }, () => []);
  const roots: number[][] = payload.spaces.map(() => []);
  for (let i = 0; i < n; i++) {
    const p = nodes.parent[i]!;
    if (p >= 0) children[p]!.push(i);
    else roots[nodes.space[i]!]!.push(i);
  }
  const end = new Int32Array(n);
  for (let i = n - 1; i >= 0; i--) {
    const kids = children[i]!;
    end[i] = kids.length ? end[kids[kids.length - 1]!]! : i + 1;
  }

  const byPair = new Map<string, GraphModel["pairs"][number]>();
  const e = payload.edges;
  for (let k = 0; k < e.from.length; k++) {
    const from = e.from[k]!;
    const to = e.to[k]!;
    const a = Math.min(from, to);
    const b = Math.max(from, to);
    const key = `${a}:${b}`;
    const pair = byPair.get(key) ?? { a, b, from, types: [], since: e.since[k]!, weight: 0 };
    if (e.type[k]! >= 0 && !pair.types.includes(e.type[k]!)) pair.types.push(e.type[k]!);
    pair.since = Math.min(pair.since, e.since[k]!);
    pair.weight += e.weight[k]!;
    byPair.set(key, pair);
  }
  const pairs = [...byPair.values()];
  const incident: number[][] = Array.from({ length: n }, () => []);
  const degree = new Int32Array(n);
  pairs.forEach((p, k) => {
    incident[p.a]!.push(k);
    incident[p.b]!.push(k);
    degree[p.a]!++;
    degree[p.b]!++;
  });
  const unlinked = Array.from({ length: n }, (_, i) => degree[i] === 0 && nodes.folder[i] !== 1 && (nodes.rendition?.[i] ?? -1) < 0);
  return { payload, n, end, children, roots, degree, pairs, incident, unlinked };
}

/**
 * The suite layer (phase 4, design §7.6) as the screens think about it: the records the reader may see, each
 * joined to the pages of this graph that link it. A record is an item after the pages: item `n + r` is record r,
 * so the keyboard, a selection and a neighbour list hold pages and records alike.
 */
export interface SuiteModel {
  payload: SuitePayload;
  /** How many records. */
  m: number;
  /** Links merged per page and record: what is drawn. `types` index the suite payload's own `types`. */
  pairs: Array<{ page: number; record: number; types: number[]; since: number; weight: number }>;
  /** For each record, the pairs it is in. */
  incident: number[][];
  /** For each page that links a record, its pairs. */
  byPage: Map<number, number[]>;
  /** Distinct pages of this graph linking each record. */
  degree: Int32Array;
}

/**
 * The graph with its suite layer joined on: a new model, the pages' own parts shared, so a payload laid out once
 * is never laid out again. A link from a page this graph does not hold is dropped, and a page that links a record
 * is linked, so it leaves the tray. No layer, or an empty one, is the graph as it was.
 */
export function withSuite(model: GraphModel, payload: SuitePayload | null | undefined): GraphModel {
  if (!payload || !payload.records.key.length) return model;
  const index = new Map(model.payload.nodes.id.map((id, i) => [id, i]));
  const m = payload.records.key.length;
  const byKey = new Map<string, SuiteModel["pairs"][number]>();
  const l = payload.links;
  for (let k = 0; k < l.page.length; k++) {
    const page = index.get(payload.pages[l.page[k]!]!);
    const record = l.record[k]!;
    if (page === undefined || record < 0 || record >= m) continue;
    const key = `${page}:${record}`;
    const pair = byKey.get(key) ?? { page, record, types: [], since: l.since[k]!, weight: 0 };
    if (l.type[k]! >= 0 && !pair.types.includes(l.type[k]!)) pair.types.push(l.type[k]!);
    pair.since = Math.min(pair.since, l.since[k]!);
    pair.weight += l.weight[k]!;
    byKey.set(key, pair);
  }
  const pairs = [...byKey.values()];
  const incident: number[][] = Array.from({ length: m }, () => []);
  const byPage = new Map<number, number[]>();
  const degree = new Int32Array(m);
  pairs.forEach((p, k) => {
    incident[p.record]!.push(k);
    degree[p.record]!++;
    byPage.set(p.page, [...(byPage.get(p.page) ?? []), k]);
  });
  const unlinked = model.unlinked.map((u, i) => u && !byPage.has(i));
  return { ...model, unlinked, suite: { payload, m, pairs, incident, byPage, degree } };
}

/** A record's item: after the pages. */
export const recordItem = (model: GraphModel, record: number): number => model.n + record;
/** The record an item is, or -1 for a page. */
export const recordOf = (model: GraphModel, item: number): number => (item >= model.n ? item - model.n : -1);

/** An item's key in the drawing: a page's id, or `record:` and the record's key. */
export function itemKey(model: GraphModel, item: number): string {
  const r = recordOf(model, item);
  return r < 0 ? model.payload.nodes.id[item]! : `record:${model.suite!.payload.records.key[r]}`;
}

export function itemTitle(model: GraphModel, item: number): string {
  const r = recordOf(model, item);
  return r < 0 ? model.payload.nodes.title[item]! : model.suite!.payload.records.title[r]!;
}

/** How connected an item is: a page's links among pages, or the pages linking a record. */
export function itemDegree(model: GraphModel, item: number): number {
  const r = recordOf(model, item);
  return r < 0 ? model.degree[item]! + (model.suite?.byPage.get(item)?.length ?? 0) : model.suite!.degree[r]!;
}

const TYPE_WORDS: Record<string, [string, string]> = {
  company: ["company", "companies"],
  contact: ["contact", "contacts"],
  deal: ["deal", "deals"],
  meeting: ["meeting", "meetings"],
  document: ["document", "documents"],
};

/** A record type in words: `deal`, or `deals` for more than one. */
export const recordTypeWord = (type: string, many = false): string => TYPE_WORDS[type]?.[many ? 1 : 0] ?? type;

/** Where a record is: "A deal in Fennec". */
export function recordPlace(model: GraphModel, record: number): string {
  const { records, apps } = model.suite!.payload;
  const word = recordTypeWord(records.type[record]!);
  return `${/^[aeiou]/.test(word) ? "An" : "A"} ${word} in ${apps[records.app[record]!]!.name}`;
}

/** Which records the shown pages link to (and, under the Suite facet, only that product's). */
export function visibleRecords(model: GraphModel, shown: Uint8Array, filters: Filters = {}): Uint8Array {
  const suite = model.suite;
  const out = new Uint8Array(suite?.m ?? 0);
  if (!suite) return out;
  const apps = suite.payload.records.app;
  for (const p of suite.pairs) if (shown[p.page] && (filters.suite === undefined || apps[p.record] === filters.suite)) out[p.record] = 1;
  return out;
}

export type ColourBy = "space" | "kind" | "author";

/** A space's slot: its manager's choice, else a mirror's (from git, 3), else its type's (0043: teal, ochre, periwinkle, or the quiet neutral, 0). */
export function spaceSlot(space: GraphSpace): number {
  if (space.colour !== null) return space.colour;
  if (space.kind === "mirrored") return 3;
  return space.slot ?? 0;
}

/**
 * The three authors who last wrote the most pages, over the whole payload rather than what a filter
 * leaves, so narrowing the view never repaints anyone (a colour follows its entity, not its rank).
 */
export function leadingAuthors(model: GraphModel): number[] {
  const counts = new Map<number, number>();
  for (const a of model.payload.nodes.author) if (a >= 0) counts.set(a, (counts.get(a) ?? 0) + 1);
  return [...counts.entries()].sort((x, y) => y[1] - x[1] || x[0] - y[0]).slice(0, 3).map(([a]) => a);
}

export interface Colouring {
  /** Each page's slot (0 the neutral). */
  slot: Uint8Array;
  legend: Array<{ slot: number; label: string }>;
}

const KIND_LABELS = ["Docs", "Files", "Interactive pages"];
/** What wears a slot by type: its type's plural, as the organisation named it (0043), or "From git" for a mirror. */
const byTypeWords = (space: GraphSpace): string | null => (space.colour !== null ? null : space.kind === "mirrored" ? "From git" : (space.type ?? null));

export function colouring(model: GraphModel, by: ColourBy): Colouring {
  const { nodes, spaces, authors } = model.payload;
  const slot = new Uint8Array(model.n);
  if (by === "kind") {
    for (let i = 0; i < model.n; i++) slot[i] = nodes.kind[i]! + 1;
    const present = [...new Set(nodes.kind)].sort();
    return { slot, legend: present.map((k) => ({ slot: k + 1, label: KIND_LABELS[k]! })) };
  }
  if (by === "author") {
    const lead = leadingAuthors(model);
    for (let i = 0; i < model.n; i++) slot[i] = lead.indexOf(nodes.author[i]!) + 1;
    const legend = lead.map((a, k) => ({ slot: k + 1, label: authors[a]!.name }));
    if (authors.length > lead.length) legend.push({ slot: 0, label: "Everyone else" });
    return { slot, legend };
  }
  const slots = spaces.map(spaceSlot);
  for (let i = 0; i < model.n; i++) slot[i] = slots[nodes.space[i]!]!;
  // Named by the spaces that wear each colour: by type, the types' names; chosen, the spaces' names.
  const legend: Colouring["legend"] = [];
  for (const s of [1, 2, 3, 0]) {
    const wearing = spaces.filter((_, k) => slots[k] === s);
    if (!wearing.length) continue;
    const chosen = wearing.filter((sp) => sp.colour !== null);
    const label =
      s === 0
        ? wearing.length === 1
          ? wearing[0]!.name
          : "Other spaces"
        : chosen.length === wearing.length && wearing.length <= 2
          ? wearing.map((w) => w.name).join(", ")
          : [...new Set(wearing.map(byTypeWords).filter((w): w is string => !!w))].join(", ") || "Spaces";
    legend.push({ slot: s, label });
  }
  return { slot, legend };
}

export const colourOf = (slot: number): string => slotColour(slot);
/** A slot's outline: the second cue, beside its colour, to which space (or kind, or author) a mark belongs. */
export const shapeOf = (slot: number): number => slotShape(slot);

export interface Filters {
  /** A space's index. */
  space?: number;
  /** A page's index: it and everything under it. */
  branch?: number;
  tag?: number;
  kind?: number;
  author?: number;
  /** Only pages an agent wrote or changed. */
  agents?: boolean;
  /** Only pages an agent first wrote at or after this moment (seconds): Home's "By agents" this week. */
  agentsSince?: number;
  /** Only pages whose newest version is at or after this moment (seconds): Home's "Changed this week". */
  changedSince?: number;
  /** A product's index in the suite layer: only pages linking its records, and only its records. */
  suite?: number;
  /** Changed within this many seconds of the payload's moment (`changed:<30d`). */
  changedWithin?: number;
  /** Newest version older than this time, seconds since the epoch (`changed:>7d`, `changed:<2026-10-01`). */
  changedBefore?: number;
  /** Newest version at or after this time, seconds since the epoch (`changed:>2026-10-01`). */
  changedAfter?: number;
  /** true: linked to something (or a folder); false: the tray, `model.unlinked`. */
  linked?: boolean;
  /** Lowercased terms; a page's title must hold every one (`"brochure"`, bare words). */
  text?: string[];
}

/** Which pages the filters leave, as of `at` (seconds; the time control), the tray's included. */
export function visible(model: GraphModel, filters: Filters, at = Infinity): Uint8Array {
  return matches(model, filters, at);
}

/**
 * The filters as a mask, for the dim-not-hide default: the same test `visible` applies, named for a caller that
 * lights the matches and lets the rest recede rather than leaving them out (`H` isolates with `visible`).
 */
export function matches(model: GraphModel, filters: Filters, at = Infinity): Uint8Array {
  const { nodes } = model.payload;
  const now = model.payload.at;
  const out = new Uint8Array(model.n);
  const from = filters.branch ?? 0;
  const to = filters.branch !== undefined ? model.end[filters.branch]! : model.n;
  for (let i = from; i < to; i++) {
    if (filters.space !== undefined && nodes.space[i] !== filters.space) continue;
    if (filters.kind !== undefined && nodes.kind[i] !== filters.kind) continue;
    if (filters.author !== undefined && !nodes.authors[i]!.includes(filters.author)) continue;
    if (filters.tag !== undefined && !nodes.tags[i]!.includes(filters.tag)) continue;
    if (filters.agents && !nodes.aiAt[i]) continue;
    if (filters.agentsSince !== undefined && !(nodes.aiAt[i]! >= filters.agentsSince)) continue;
    if (filters.changedSince !== undefined && !(nodes.changed[i]! >= filters.changedSince)) continue;
    if (filters.suite !== undefined && !linksProduct(model, i, filters.suite)) continue;
    if (filters.changedWithin !== undefined && nodes.changed[i]! < now - filters.changedWithin) continue;
    if (filters.changedBefore !== undefined && nodes.changed[i]! >= filters.changedBefore) continue;
    if (filters.changedAfter !== undefined && nodes.changed[i]! < filters.changedAfter) continue;
    if (filters.linked !== undefined && model.unlinked[i] === filters.linked) continue;
    if (filters.text?.length) {
      const title = nodes.title[i]!.toLowerCase();
      if (!filters.text.every((t) => title.includes(t))) continue;
    }
    if (nodes.born[i]! > at) continue;
    out[i] = 1;
  }
  return out;
}

/**
 * What the key has switched off, taken out of a shown mask: each row of the key is a toggle named by a key
 * (`slot:<colourBy>:<n>` for a colour, `kind:<n>`, `agents`). A colour key carries its colouring so switching
 * Colour by never hides what the new colouring paints.
 */
export function withoutKeyed(model: GraphModel, shown: Uint8Array, colours: Colouring, by: ColourBy, off: ReadonlySet<string>): Uint8Array {
  if (!off.size) return shown;
  const { nodes } = model.payload;
  const out = new Uint8Array(shown);
  for (let i = 0; i < model.n; i++) {
    if (!out[i]) continue;
    if (off.has(`slot:${by}:${colours.slot[i]}`) || off.has(`kind:${nodes.kind[i]}`) || (off.has("agents") && nodes.aiAt[i]! > 0)) out[i] = 0;
  }
  return out;
}

/** The key's switches over the suite layer: `records` takes every record out, `app:<n>` one product's. */
export function withoutKeyedRecords(model: GraphModel, records: Uint8Array, off: ReadonlySet<string>): Uint8Array {
  const suite = model.suite;
  if (!suite || !off.size) return records;
  const all = off.has("records");
  const out = new Uint8Array(records);
  for (let r = 0; r < out.length; r++) if (out[r] && (all || off.has(`app:${suite.payload.records.app[r]}`))) out[r] = 0;
  return out;
}

/** Whether a page links a record of the suite layer's product `app`. */
function linksProduct(model: GraphModel, i: number, app: number): boolean {
  const suite = model.suite;
  return !!suite?.byPage.get(i)?.some((k) => suite.payload.records.app[suite.pairs[k]!.record] === app);
}

/**
 * What is drawn as one dot: a page, or a branch of the tree (a page and everything under it, or a
 * whole space) folded into a cluster. `members` counts the shown pages it holds. With the suite layer,
 * a record too, or a product's records folded into one disc (`members` its records).
 */
export type Unit =
  | { kind: "page"; node: number }
  | { kind: "branch"; node: number; members: number }
  | { kind: "space"; space: number; members: number }
  | { kind: "record"; record: number }
  | { kind: "app"; app: number; members: number };

/** A product's folded records, in `cut`'s `open` set: past every space's `-1 - space`. */
export const appOpenKey = (app: number): number => -1_000_000 - app;

/**
 * The tree cut into at most `budget` units, splitting the biggest first: every space starts as one
 * unit and the largest unit is opened into its pages and branches until the next split would pass
 * the budget. With `shownCount` at or under `clusterAt`, every shown page is its own unit and nothing
 * is folded (§7.4: clustered past 5,000 nodes). `open` holds branches the reader opened (a space as
 * `-1 - spaceIndex`); each is split whatever its size.
 *
 * `records` (`visibleRecords`) adds the suite layer: each shown record its own unit while the pages are,
 * and once they fold, each product's records folded into one disc (`appOpenKey` opens it), split like any
 * other cluster while the budget allows.
 */
export function cut(model: GraphModel, shown: Uint8Array, opts: { clusterAt: number; budget: number; open?: ReadonlySet<number>; records?: Uint8Array }): Unit[] {
  const { nodes } = model.payload;
  let shownCount = 0;
  for (let i = 0; i < model.n; i++) shownCount += shown[i]!;
  const drawable = (i: number) => shown[i] === 1 && (nodes.folder[i] !== 1 || model.degree[i]! > 0);
  const suite = model.suite;
  const records = suite && opts.records ? opts.records : null;
  const recordsOf = (app: number | null): Unit[] => {
    const out: Unit[] = [];
    if (records) for (let r = 0; r < suite!.m; r++) if (records[r] && (app === null || suite!.payload.records.app[r] === app)) out.push({ kind: "record", record: r });
    return out;
  };
  if (shownCount <= opts.clusterAt) {
    const out: Unit[] = [];
    for (let i = 0; i < model.n; i++) if (drawable(i)) out.push({ kind: "page", node: i });
    return [...out, ...recordsOf(null)];
  }
  // Shown pages in each subtree, by the contiguous runs.
  const prefix = new Int32Array(model.n + 1);
  for (let i = 0; i < model.n; i++) prefix[i + 1] = prefix[i]! + shown[i]!;
  const inside = (i: number) => prefix[model.end[i]!]! - prefix[i]!;
  const spaceCount = (s: number) => model.roots[s]!.reduce((sum, r) => sum + inside(r), 0);

  const units: Unit[] = [];
  model.payload.spaces.forEach((_, s) => {
    const members = spaceCount(s);
    if (members) units.push({ kind: "space", space: s, members });
  });
  suite?.payload.apps.forEach((_, a) => {
    const members = recordsOf(a).length;
    if (members) units.push({ kind: "app", app: a, members });
  });
  const open = opts.open ?? new Set<number>();
  const split = (u: Unit): Unit[] => {
    if (u.kind === "app") return recordsOf(u.app);
    const kids = u.kind === "space" ? model.roots[u.space]! : u.kind === "branch" ? model.children[u.node]! : [];
    const out: Unit[] = [];
    if (u.kind === "branch" && drawable(u.node)) out.push({ kind: "page", node: u.node });
    for (const k of kids) {
      const members = inside(k);
      if (!members) continue;
      if (model.children[k]!.length === 0 || members === 1) {
        if (drawable(k)) out.push({ kind: "page", node: k });
      } else out.push({ kind: "branch", node: k, members });
    }
    return out;
  };
  const openKey = (u: Unit) => (u.kind === "space" ? -1 - u.space : u.kind === "branch" ? u.node : u.kind === "app" ? appOpenKey(u.app) : null);
  // The reader's opened branches first, whatever the budget.
  for (let changed = true; changed; ) {
    changed = false;
    for (let k = 0; k < units.length; k++) {
      const key = openKey(units[k]!);
      if (key !== null && open.has(key)) {
        units.splice(k, 1, ...split(units[k]!));
        changed = true;
        break;
      }
    }
  }
  for (;;) {
    let best = -1;
    let size = 1;
    units.forEach((u, k) => {
      if (u.kind !== "page" && u.kind !== "record" && u.members > size) {
        size = u.members;
        best = k;
      }
    });
    if (best < 0) break;
    const parts = split(units[best]!);
    if (units.length - 1 + parts.length > opts.budget) break;
    units.splice(best, 1, ...parts);
  }
  return units;
}

/** Which unit each shown page is drawn in, -1 for none. */
export function unitOf(model: GraphModel, units: Unit[]): Int32Array {
  const out = new Int32Array(model.n).fill(-1);
  units.forEach((u, k) => {
    if (u.kind === "page") out[u.node] = k;
    else if (u.kind === "branch") for (let i = u.node; i < model.end[u.node]!; i++) out[i] = k;
    else if (u.kind === "space") for (const r of model.roots[u.space]!) for (let i = r; i < model.end[r]!; i++) out[i] = k;
  });
  // A page drawn on its own inside a branch that is also a unit keeps its own dot.
  units.forEach((u, k) => {
    if (u.kind === "page") out[u.node] = k;
  });
  return out;
}

/** Which unit each record is drawn in, -1 for none: its own, or its product's folded disc. */
export function recordUnitOf(model: GraphModel, units: Unit[]): Int32Array {
  const suite = model.suite;
  const out = new Int32Array(suite?.m ?? 0).fill(-1);
  if (!suite) return out;
  units.forEach((u, k) => {
    if (u.kind === "app") for (let r = 0; r < suite.m; r++) if (suite.payload.records.app[r] === u.app) out[r] = k;
  });
  units.forEach((u, k) => {
    if (u.kind === "record") out[u.record] = k;
  });
  return out;
}

/**
 * The time control's span: from when the graph began to grow to the payload's moment. One page dated
 * a year before the rest (an old file in an import) would squeeze the whole history into the last few
 * bars, so the span starts at the first half percent of births; anything older is there from the start.
 */
export function timeSpan(model: GraphModel): { from: number; to: number } {
  const born = model.payload.nodes.born.filter((b) => b > 0).sort((a, b) => a - b);
  const from = born.length ? born[Math.floor(born.length * 0.005)]! : model.payload.at;
  return { from: Math.min(from, model.payload.at), to: model.payload.at };
}

/** Pages born per bucket across the span, for the time control's histogram. */
export function births(model: GraphModel, buckets: number): { pages: number[]; ai: number[] } {
  const { from, to } = timeSpan(model);
  const pages = new Array<number>(buckets).fill(0);
  const ai = new Array<number>(buckets).fill(0);
  const width = Math.max(1, to - from);
  const bucket = (t: number) => Math.min(buckets - 1, Math.max(0, Math.floor(((t - from) / width) * buckets)));
  const { born, aiAt } = model.payload.nodes;
  for (let i = 0; i < model.n; i++) {
    if (born[i]! > 0) pages[bucket(born[i]!)]!++;
    if (aiAt[i]! > 0) ai[bucket(aiAt[i]!)]!++;
  }
  return { pages, ai };
}

/** The branches worth a label at low zoom: each space, and every folder or page holding at least `min` shown pages. */
export function labelledBranches(model: GraphModel, shown: Uint8Array, min: number): Array<{ node: number; members: number }> {
  const prefix = new Int32Array(model.n + 1);
  for (let i = 0; i < model.n; i++) prefix[i + 1] = prefix[i]! + shown[i]!;
  const out: Array<{ node: number; members: number }> = [];
  for (let i = 0; i < model.n; i++) {
    if (!model.children[i]!.length) continue;
    const members = prefix[model.end[i]!]! - prefix[i]!;
    if (members >= min) out.push({ node: i, members });
  }
  return out;
}

/** A page's place: its space, then the titles above it. */
export function pathOf(model: GraphModel, i: number): string[] {
  const { nodes, spaces } = model.payload;
  const out: string[] = [];
  for (let p = nodes.parent[i]!; p >= 0; p = nodes.parent[p]!) out.unshift(nodes.title[p]!);
  out.unshift(spaces[nodes.space[i]!]!.name);
  return out;
}


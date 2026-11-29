/**
 * Where every page sits (design §7.4), computed once per payload and kept, so filtering, the time
 * control and opening a cluster only show and hide: nothing moves under the reader's eye.
 *
 * The tree is the map and the links are the threads across it. Every space is a disc, every branch a
 * disc inside it, every page a point in its branch (circle packing, `d3-hierarchy`), the biggest
 * spaces in the middle and the small ones around them. A branch is therefore always one contiguous
 * region, which is what lets the graph cluster by branch, label a branch where it is, and fold 50,000
 * pages into a few hundred discs without moving any of them. A page that is linked more takes a little
 * more room, so a hub has space for its threads.
 *
 * Deterministic and linear: the same payload always lands the same way, in tens of milliseconds at
 * 50,000 pages (`layout.test.ts`).
 */
import { hierarchy, pack, type HierarchyCircularNode } from "d3-hierarchy";
import type { GraphModel, Unit } from "./model";

export interface Positions {
  x: Float32Array;
  y: Float32Array;
  /** Each page's own disc (its room). */
  r: Float32Array;
  /** The disc of each page that holds pages (its branch), else 0 radius: where a branch is named. */
  branch: { x: Float32Array; y: Float32Array; r: Float32Array };
  spaces: Array<{ x: number; y: number; r: number }>;
  /** The suite layer's places (`layoutSuite`), once it has come. */
  suite?: SuitePositions;
}

/** Each record's point and room, each product's disc at the map's edge, and each record type's disc inside it. */
export interface SuitePositions {
  x: Float32Array;
  y: Float32Array;
  r: Float32Array;
  /** By the suite payload's app index; null for a product with no record drawn. */
  apps: Array<{ x: number; y: number; r: number } | null>;
  /** A product holding records of more than one type keeps each type together, named like a branch. */
  groups: Array<{ app: number; type: string; x: number; y: number; r: number }>;
}

/** A seeded number in [0, 1) from a page's id, so a page's place inside its room is the same every time. */
function jitter(id: string, salt: number): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

interface Item {
  /** A page's index; null for a space or the root. */
  page: number | null;
  space?: number;
  /** A page's own point, beside the pages under it. */
  self?: boolean;
  children?: Item[];
}

/** The side of the square the layout fills; the canvas scales it to the view. */
export const LAYOUT_SIZE = 1000;

export function layout(model: GraphModel): Positions {
  const { nodes, spaces } = model.payload;
  const item = (i: number): Item => {
    const kids = model.children[i]!;
    if (!kids.length) return { page: i };
    const own: Item[] = nodes.folder[i] === 1 && model.degree[i] === 0 ? [] : [{ page: i, self: true }];
    return { page: i, children: [...own, ...kids.map(item)] };
  };
  const root: Item = {
    page: null,
    children: spaces.map((_, s) => ({ page: null, space: s, children: model.roots[s]!.map(item) })).filter((s) => s.children.length),
  };
  const weight = (it: Item) => (it.page === null ? 0 : it.children ? 0 : 1 + Math.sqrt(model.degree[it.page]!) * 0.8);
  const h = hierarchy(root, (d) => d.children)
    .sum(weight)
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
  const packed = pack<Item>()
    .size([LAYOUT_SIZE, LAYOUT_SIZE])
    .padding((d) => (d.depth === 0 ? 28 : d.depth === 1 ? 6 : 1.5))(h);

  const x = new Float32Array(model.n);
  const y = new Float32Array(model.n);
  const r = new Float32Array(model.n);
  const branch = { x: new Float32Array(model.n), y: new Float32Array(model.n), r: new Float32Array(model.n) };
  const spaceDiscs = spaces.map(() => ({ x: LAYOUT_SIZE / 2, y: LAYOUT_SIZE / 2, r: 0 }));
  packed.each((d: HierarchyCircularNode<Item>) => {
    const it = d.data;
    if (it.space !== undefined) spaceDiscs[it.space] = { x: d.x, y: d.y, r: d.r };
    if (it.page === null) return;
    if (it.children) {
      branch.x[it.page] = d.x;
      branch.y[it.page] = d.y;
      branch.r[it.page] = d.r;
    }
    // A page with pages under it sits at its own point; a folder with none of its own, at its middle.
    if (it.self || !it.children || !it.children.some((c) => c.self)) {
      // Anywhere in its room rather than at its middle, so a branch reads as a field of stars, not a lattice.
      const id = nodes.id[it.page]!;
      const a = jitter(id, 1) * Math.PI * 2;
      const off = it.children && !it.self ? 0 : Math.sqrt(jitter(id, 2)) * d.r * 0.9;
      x[it.page] = d.x + Math.cos(a) * off;
      y[it.page] = d.y + Math.sin(a) * off;
      r[it.page] = d.r;
    }
  });
  return { x, y, r, branch, spaces: spaceDiscs };
}

/**
 * How many links a record's size and room count, at most: where a page's disc stops growing (`pageSize` reaches
 * its cap at 32), so a deal linked from 300 pages is a hub, never a field that pushes the rest of its product aside.
 */
export const HUB_LINKS = 32;
export const recordWeight = (links: number) => 1 + Math.sqrt(Math.min(links, HUB_LINKS)) * 0.8;

/**
 * The suite layer's places (design §7.6), added to a layout without moving a page: each product is a disc at the
 * map's edge, east of it, its records packed inside (the most linked in the middle, each type together when
 * there are several), the disc as dense as the map so a few records never fill a field. Deterministic, like the
 * pages' layout.
 */
export function layoutSuite(model: GraphModel, at: Positions): Positions {
  const suite = model.suite;
  if (!suite) return at;
  const { records, apps } = suite.payload;
  const R = LAYOUT_SIZE / 2;
  const GAP = 28;
  let pagesWeight = 0;
  for (let i = 0; i < model.n; i++) if (model.payload.nodes.folder[i] !== 1) pagesWeight += 1 + Math.sqrt(model.degree[i]!) * 0.8;
  const x = new Float32Array(suite.m);
  const y = new Float32Array(suite.m);
  const r = new Float32Array(suite.m);
  const groups: SuitePositions["groups"] = [];
  type Leaf = { record?: number; type?: string; children?: Leaf[] };
  const packed = apps.map((_, a) => {
    const mine: number[] = [];
    for (let k = 0; k < suite.m; k++) if (records.app[k] === a && suite.degree[k]! > 0) mine.push(k);
    if (!mine.length) return null;
    const types = [...new Set(mine.map((k) => records.type[k]!))].sort();
    const leaf = (k: number): Leaf => ({ record: k });
    const root: Leaf = { children: types.length > 1 ? types.map((t) => ({ type: t, children: mine.filter((k) => records.type[k] === t).map(leaf) })) : mine.map(leaf) };
    const weight = mine.reduce((sum, k) => sum + recordWeight(suite.degree[k]!), 0);
    // As dense as the map, never more than a small share of it: a handful of records is a small disc, not a planet.
    const radius = Math.min(R * 0.3, Math.max(R * 0.06, R * Math.sqrt(weight / Math.max(1, pagesWeight))));
    const h = hierarchy(root, (d) => d.children)
      .sum((d) => (d.record === undefined ? 0 : recordWeight(suite.degree[d.record]!)))
      .sort((p, q) => (q.value ?? 0) - (p.value ?? 0) || String(p.data.record ?? p.data.type).localeCompare(String(q.data.record ?? q.data.type)));
    return { radius, nodes: pack<Leaf>().size([radius * 2, radius * 2]).padding((d) => (d.depth === 0 ? 4 : 1.5))(h) };
  });
  // Around the east of the map, one beside the next, centred on its middle.
  const half = packed.map((p) => (p ? Math.asin(Math.min(1, (p.radius + GAP / 2) / (R + GAP + p.radius))) : 0));
  let angle = -half.reduce((a, b) => a + b, 0);
  const discs = packed.map((p, a) => {
    if (!p) return null;
    angle += half[a]!;
    const d = R + GAP + p.radius;
    const disc = { x: R + Math.cos(angle) * d, y: R + Math.sin(angle) * d, r: p.radius };
    angle += half[a]!;
    p.nodes.each((n: HierarchyCircularNode<Leaf>) => {
      const px = disc.x - p.radius + n.x;
      const py = disc.y - p.radius + n.y;
      if (n.data.record !== undefined) {
        x[n.data.record] = px;
        y[n.data.record] = py;
        r[n.data.record] = n.r;
      } else if (n.data.type !== undefined) groups.push({ app: a, type: n.data.type, x: px, y: py, r: n.r });
    });
    return disc;
  });
  return { ...at, suite: { x, y, r, apps: discs, groups } };
}

/** Where a unit is drawn: a page at its place, a cluster at the middle of the pages it holds, a product's folded records at its disc's middle. */
export function unitPositions(model: GraphModel, units: Unit[], at: Positions, shown: Uint8Array): Array<{ x: number; y: number }> {
  return units.map((u) => {
    if (u.kind === "page") return { x: at.x[u.node]!, y: at.y[u.node]! };
    if (u.kind === "record") return { x: at.suite?.x[u.record] ?? 0, y: at.suite?.y[u.record] ?? 0 };
    if (u.kind === "app") return { x: at.suite?.apps[u.app]?.x ?? 0, y: at.suite?.apps[u.app]?.y ?? 0 };
    const ranges = u.kind === "branch" ? [[u.node, model.end[u.node]!]] : model.roots[u.space]!.map((r) => [r, model.end[r]!]);
    let sx = 0;
    let sy = 0;
    let c = 0;
    for (const [a, b] of ranges) {
      for (let i = a!; i < b!; i++) {
        if (!shown[i]) continue;
        sx += at.x[i]!;
        sy += at.y[i]!;
        c++;
      }
    }
    return c ? { x: sx / c, y: sy / c } : { x: 0, y: 0 };
  });
}

/**
 * A page's local graph (§7.4), laid out around it: the page in the middle, its neighbours on a ring,
 * and the pages two steps out on a wider ring beside the neighbour that reaches them, so a panel the
 * size of a paragraph still reads as "this page, and what is around it".
 */
export function radialLayout(nodes: Array<{ id: string; depth: 0 | 1 | 2 }>, edges: Array<{ from: string; to: string }>): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  const root = nodes.find((n) => n.depth === 0);
  if (!root) return out;
  out.set(root.id, { x: 0, y: 0 });
  const first = nodes.filter((n) => n.depth === 1);
  const second = nodes.filter((n) => n.depth === 2);
  const near = new Map<string, string[]>();
  for (const n of second) {
    const via = edges.find((e) => (e.from === n.id && first.some((f) => f.id === e.to)) || (e.to === n.id && first.some((f) => f.id === e.from)));
    const parent = via ? (via.from === n.id ? via.to : via.from) : first[0]?.id;
    if (!parent) continue;
    near.set(parent, [...(near.get(parent) ?? []), n.id]);
  }
  // Each neighbour gets an arc as wide as what hangs off it.
  const weight = (id: string) => 1 + (near.get(id)?.length ?? 0) * 0.6;
  const total = first.reduce((s, f) => s + weight(f.id), 0) || 1;
  let angle = -Math.PI / 2;
  for (const f of first) {
    const span = (weight(f.id) / total) * Math.PI * 2;
    const mid = angle + span / 2;
    out.set(f.id, { x: Math.cos(mid) * 100, y: Math.sin(mid) * 100 });
    const kids = near.get(f.id) ?? [];
    kids.forEach((k, j) => {
      const a = angle + (span * (j + 0.5)) / Math.max(1, kids.length);
      out.set(k, { x: Math.cos(a) * 190, y: Math.sin(a) * 190 });
    });
    angle += span;
  }
  return out;
}

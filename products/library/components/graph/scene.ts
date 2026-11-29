/**
 * From the model to what is drawn (`canvas.ts`'s `Scene`): which units, where, how big, in what
 * colour and shape, with which threads and labels. Pure, so the full screen, home's band and a space's
 * constellation draw the same graph the same way, and `scene.test.ts` can hold it.
 */
import { KIND_CODES } from "@/lib/graph/payload";
import { spaceKindOf, type Scene, type SceneEdge, type SceneLabel, type SceneNode, type SceneRegion } from "./canvas";
import { cleanTitle, disambiguate, type LabelEntry } from "./labels";
import { unitPositions, type Positions } from "./layout";
import { colourOf, shapeOf, spaceSlot, unitOf, labelledBranches, recordTypeWord, recordUnitOf, type Colouring, type GraphModel, type Unit } from "./model";

export interface SceneOptions {
  colouring: Colouring;
  shown: Uint8Array;
  units: Unit[];
  /** Draw pages with no link either way (the tray's) as dust; false leaves them to the tray. */
  dust: boolean;
  /** A small view labels only its spaces and its biggest hubs. */
  compact?: boolean;
  /** The suite layer's shown records (`visibleRecords`), drawn in the neutral with their product's mark. */
  records?: Uint8Array;
  /** false leaves typed links out (the key's Typed link switched off). */
  typed?: boolean;
}

/** A unit's key in the drawing: a page's id, the branch or space it folds, a record, or a product's folded records. */
export function unitKey(model: GraphModel, u: Unit): string {
  switch (u.kind) {
    case "page":
      return model.payload.nodes.id[u.node]!;
    case "branch":
      return `branch:${model.payload.nodes.id[u.node]}`;
    case "space":
      return `space:${model.payload.spaces[u.space]!.id}`;
    case "record":
      return `record:${model.suite!.payload.records.key[u.record]}`;
    case "app":
      return `app:${model.suite!.payload.apps[u.app]!.app}`;
  }
}

/** The most threads one scene draws: past it, the strongest (typed first, then the heaviest bundles). */
export const MAX_THREADS = 6_000;

/** A linked page's disc: never small, and growing with its connections, so what is linked is unmistakable. */
export const pageSize = (degree: number) => Math.min(20, 3.6 + 2.9 * Math.sqrt(degree));
export const clusterSize = (members: number) => Math.min(34, 7 + 2.4 * Math.sqrt(members));
/** The smallest a record is drawn: big enough for its product's two-letter mark at the canon's 11px floor. */
export const RECORD_MIN_SIZE = 10;

export function buildScene(model: GraphModel, at: Positions, opts: SceneOptions): Scene {
  const { nodes, spaces, types } = model.payload;
  const units = opts.dust ? opts.units : opts.units.filter((u) => u.kind !== "page" || !model.unlinked[u.node]);
  const where = unitPositions(model, units, at, opts.shown);
  const out: SceneNode[] = [];
  const drawnHere = (i: number) => opts.shown[i] === 1 && (opts.dust || !model.unlinked[i]);
  let drawn = 0;
  for (let i = 0; i < model.n; i++) if (drawnHere(i)) drawn++;
  // A branch worth naming holds a share of what is drawn: at 50,000 pages a five-page folder is not a place.
  const named = opts.compact ? [] : labelledBranches(model, opts.shown, Math.max(5, Math.round(drawn * 0.002)));
  // Titles for the map: cleaned, and a name repeated across branches or spaces takes its nearest distinct parent.
  const branchNamed = new Set(named.map((b) => b.node));
  const ancestors = (i: number): string[] => {
    const up: string[] = [];
    for (let p = nodes.parent[i]!, d = 0; p >= 0 && d < 4; p = nodes.parent[p]!, d++) up.push(nodes.title[p]!);
    up.push(spaces[nodes.space[i]!]?.name ?? "");
    return up.filter(Boolean);
  };
  const entries: LabelEntry[] = [];
  for (const u of units) if (u.kind === "page" && !branchNamed.has(u.node)) entries.push({ key: nodes.id[u.node]!, title: nodes.title[u.node]!, ancestors: ancestors(u.node) });
  for (const b of named) entries.push({ key: `branch:${nodes.id[b.node]}`, title: nodes.title[b.node]!, ancestors: ancestors(b.node) });
  const mapName = disambiguate(entries);
  // In a small view, the best connected few carry their names whatever the zoom.
  const hubs = new Set<number>();
  if (opts.compact) {
    const ranked = units.flatMap((u) => (u.kind === "page" && model.degree[u.node]! > 1 ? [u.node] : [])).sort((a, b) => model.degree[b]! - model.degree[a]!);
    for (const i of ranked.slice(0, 10)) hubs.add(i);
  }
  const firstBorn = (u: Unit) => {
    let b = Infinity;
    const ranges = u.kind === "branch" ? [[u.node, model.end[u.node]!]] : u.kind === "space" ? model.roots[u.space]!.map((r) => [r, model.end[r]!]) : [];
    for (const [a, z] of ranges) for (let i = a!; i < z!; i++) if (opts.shown[i] && nodes.born[i]! > 0 && nodes.born[i]! < b) b = nodes.born[i]!;
    return Number.isFinite(b) ? b : 0;
  };
  // A record arrives with the first link to it from a page drawn here; a product's disc, with its first record.
  const suite = model.suite;
  const recordBorn = new Float64Array(suite?.m ?? 0).fill(Infinity);
  if (suite && opts.records) for (const p of suite.pairs) if (opts.shown[p.page] && opts.records[p.record]) recordBorn[p.record] = Math.min(recordBorn[p.record]!, p.since);
  units.forEach((u, k) => {
    const p = where[k]!;
    if (u.kind === "record" || u.kind === "app") {
      const { records, apps } = suite!.payload;
      const born = u.kind === "record" ? recordBorn[u.record]! : Math.min(...records.app.flatMap((a, r) => (a === u.app ? [recordBorn[r]!] : [])));
      out.push({
        key: unitKey(model, u),
        x: p.x,
        y: -p.y,
        // Sized by its links, capped where a page's disc is (a record every page cites is a hub, not a blot), and
        // never too small to carry its mark at a desk.
        size: u.kind === "record" ? Math.max(RECORD_MIN_SIZE, pageSize(suite!.degree[u.record]!)) : clusterSize(u.members),
        // The canvas's own neutral, whatever the colouring: no product brings a colour of its own.
        color: colourOf(0),
        shape: shapeOf(0),
        label: u.kind === "record" ? cleanTitle(records.title[u.record]!) : "",
        fullTitle: u.kind === "record" ? records.title[u.record]! : undefined,
        degree: u.kind === "record" ? suite!.degree[u.record]! : undefined,
        mark: apps[u.kind === "record" ? records.app[u.record]! : u.app]!.mark,
        ...(u.kind === "app" ? { cluster: { members: u.members } } : {}),
        born: Number.isFinite(born) ? born : 0,
      });
      return;
    }
    if (u.kind === "page") {
      const i = u.node;
      const dust = model.unlinked[i]!;
      out.push({
        key: nodes.id[i]!,
        x: p.x,
        y: -p.y,
        // An agent's page keeps a size its ring can be seen at, linked or not.
        size: nodes.aiAt[i]! > 0 ? Math.max(5, pageSize(model.degree[i]!)) : dust ? 1.8 : pageSize(model.degree[i]!),
        color: colourOf(opts.colouring.slot[i]!),
        shape: shapeOf(opts.colouring.slot[i]!),
        label: mapName.get(nodes.id[i]!) ?? cleanTitle(nodes.title[i]!),
        fullTitle: nodes.title[i]!,
        pageKind: KIND_CODES[nodes.kind[i]!],
        degree: model.degree[i]!,
        ai: nodes.aiAt[i]! > 0,
        dust,
        forceLabel: hubs.has(i),
        born: nodes.born[i]!,
        aiAt: nodes.aiAt[i]!,
      });
    } else {
      const root = u.kind === "branch" ? u.node : model.roots[u.space]![0]!;
      out.push({
        key: unitKey(model, u),
        x: p.x,
        y: -p.y,
        size: clusterSize(u.members),
        color: colourOf(opts.colouring.slot[root]!),
        shape: shapeOf(opts.colouring.slot[root]!),
        label: "",
        cluster: { members: u.members },
        born: firstBorn(u),
      });
    }
  });

  // Threads: a pair between two drawn units, folded onto their clusters, typed when any link is.
  const drawnUnit = unitOf(model, units);
  const keys = units.map((u) => unitKey(model, u));
  const edges = new Map<string, SceneEdge>();
  for (const pair of model.pairs) {
    if (!opts.shown[pair.a] || !opts.shown[pair.b]) continue;
    const ua = drawnUnit[pair.from === pair.a ? pair.a : pair.b]!;
    const ub = drawnUnit[pair.from === pair.a ? pair.b : pair.a]!;
    if (ua < 0 || ub < 0 || ua === ub) continue;
    const key = `${keys[ua]}>${keys[ub]}`;
    const typed = pair.types.length > 0;
    if (typed && opts.typed === false) continue;
    const was = edges.get(key);
    const label = pair.types.map((t) => types[t]).join(", ");
    if (was) {
      was.size = Math.min(4, was.size + 0.25);
      if (typed) {
        was.typed = true;
        was.label = [was.label, label].filter(Boolean).join(", ");
      }
      was.since = Math.min(was.since ?? Infinity, pair.since);
    } else {
      // A thread in the grey of the page the link is written in.
      const writer = pair.from === pair.a ? pair.a : pair.b;
      edges.set(key, { key, source: keys[ua]!, target: keys[ub]!, size: typed ? 1.5 : 0.9, typed, label: typed ? label : undefined, since: pair.since, color: colourOf(opts.colouring.slot[writer]!) });
    }
  }

  // Threads to records: from the page that wrote the link, or its cluster, in that page's colour.
  if (suite && opts.records) {
    const recordUnit = recordUnitOf(model, units);
    for (const pair of suite.pairs) {
      if (!opts.shown[pair.page] || !opts.records[pair.record]) continue;
      const ua = drawnUnit[pair.page]!;
      const ub = recordUnit[pair.record]!;
      if (ua < 0 || ub < 0) continue;
      const key = `${keys[ua]}>${keys[ub]}`;
      const typed = pair.types.length > 0;
      if (typed && opts.typed === false) continue;
      const label = pair.types.map((t) => suite.payload.types[t]).join(", ");
      const was = edges.get(key);
      if (was) {
        was.size = Math.min(4, was.size + 0.25);
        if (typed) {
          was.typed = true;
          was.label = [was.label, label].filter(Boolean).join(", ");
        }
        was.since = Math.min(was.since ?? Infinity, pair.since);
      } else edges.set(key, { key, source: keys[ua]!, target: keys[ub]!, size: typed ? 1.5 : 0.9, typed, label: typed ? label : undefined, since: pair.since, color: colourOf(opts.colouring.slot[pair.page]!) });
    }
  }

  // Folded, threads between clusters are many and mostly single links: draw the strongest few thousand.
  let threads = [...edges.values()];
  if (threads.length > MAX_THREADS) threads = threads.sort((a, b) => Number(b.typed) - Number(a.typed) || b.size - a.size).slice(0, MAX_THREADS);

  // Labels for the places: each space and each branch big enough to name, on the rim of its disc.
  const labels: SceneLabel[] = [];
  const labelledAt: number[] = [];
  spaces.forEach((s, k) => {
    let c = 0;
    for (const root of model.roots[k]!) for (let i = root; i < model.end[root]!; i++) if (drawnHere(i)) c++;
    if (!c) return;
    // Named on the rim of its territory, like a region on a map: a big space in the display face, a small one quietly.
    const disc = at.spaces[k]!;
    const big = c >= Math.max(20, drawn * 0.02);
    // A small space is named quietly; every space is named, since its circle is drawn (`circle`).
    labels.push({ key: `space:${s.id}`, x: disc.x, y: -(disc.y - disc.r), text: s.name, tier: big ? 0 : 1, count: c, radius: big ? undefined : disc.r, circle: disc.r, kind: spaceKindOf(spaceSlot(s)) });
  });
  if (!opts.compact) {
    for (const b of named) {
      labelledAt.push(b.node);
      const r = at.branch.r[b.node]!;
      if (!r || nodes.parent[b.node] === undefined) continue;
      labels.push({ key: `branch:${nodes.id[b.node]}`, x: at.branch.x[b.node]!, y: -(at.branch.y[b.node]! - r), text: mapName.get(`branch:${nodes.id[b.node]}`) ?? cleanTitle(nodes.title[b.node]!), full: nodes.title[b.node]!, tier: nodes.parent[b.node]! < 0 ? 1 : 2, count: b.members, radius: r });
    }
  }
  // The map under it all: each space's territory, and the outline of each big branch inside one.
  const regions: SceneRegion[] = [];
  spaces.forEach((_, k) => {
    if (!labels.some((l) => l.key === `space:${spaces[k]!.id}`)) return;
    const disc = at.spaces[k]!;
    regions.push({ x: disc.x, y: -disc.y, r: disc.r, color: colourOf(opts.colouring.slot[model.roots[k]![0]!] ?? 0), filled: true, kind: spaceKindOf(spaceSlot(spaces[k]!)) });
  });
  if (!opts.compact) {
    const indexOf = new Map(labelledAt.map((i) => [`branch:${nodes.id[i]}`, i]));
    for (const l of labels) {
      if (l.tier !== 1 || l.radius === undefined) continue;
      const i = indexOf.get(l.key);
      if (i === undefined) continue;
      regions.push({ x: at.branch.x[i]!, y: -at.branch.y[i]!, r: at.branch.r[i]!, color: colourOf(opts.colouring.slot[i]!), filled: false });
    }
  }
  // Each product's disc, named on its rim like a space, in the neutral; inside it, each type's outline once it is a place.
  if (suite && opts.records && at.suite) {
    const shownIn = suite.payload.apps.map(() => 0);
    const typesIn = new Map<string, number>();
    for (let r = 0; r < suite.m; r++) {
      if (!opts.records[r]) continue;
      shownIn[suite.payload.records.app[r]!]!++;
      const t = `${suite.payload.records.app[r]}:${suite.payload.records.type[r]}`;
      typesIn.set(t, (typesIn.get(t) ?? 0) + 1);
    }
    suite.payload.apps.forEach((a, k) => {
      const disc = at.suite!.apps[k];
      if (!disc || !shownIn[k]) return;
      labels.push({ key: `app:${a.app}`, x: disc.x, y: -(disc.y - disc.r), text: a.name, tier: 0, count: shownIn[k] });
      regions.push({ x: disc.x, y: -disc.y, r: disc.r, color: colourOf(0), filled: true });
    });
    if (!opts.compact)
      for (const g of at.suite.groups) {
        const count = typesIn.get(`${g.app}:${g.type}`);
        if (!count) continue;
        const word = recordTypeWord(g.type, true);
        labels.push({ key: `app:${suite.payload.apps[g.app]!.app}:${g.type}`, x: g.x, y: -(g.y - g.r), text: word[0]!.toUpperCase() + word.slice(1), tier: 1, count, radius: g.r });
        regions.push({ x: g.x, y: -g.y, r: g.r, color: colourOf(0), filled: false });
      }
  }
  return { nodes: out, edges: threads, labels, regions };
}

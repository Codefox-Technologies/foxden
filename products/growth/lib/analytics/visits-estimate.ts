import type { DeviceWords } from "./device";
import { dayNumberOf, VISITORS } from "./visitor-code";

/**
 * Everything is written as it happens, never at a visit's end, so a restart loses nothing already counted: a visit's
 * first page adds a one-page visit, and a second page takes it back. The plan works on copies and changes the memory
 * only through `commit`, once the write has committed. A code the memory does not hold is first looked for in the
 * day's visit rows, so it is never a new visitor twice in a day.
 */

export const ESTIMATE_LIMITS = { codes: 300_000, paths: 50, actions: 20, sources: 20, idleMs: 30 * 60_000 } as const;

export interface VisitSource {
  source: string;
  medium: string;
  campaign: string;
  content: string;
  term: string;
  referrer: string;
  click: string;
}

/** The order the collector's source rows key a tuple in: keep the two the same. */
export const sourceKeyOf = (s: VisitSource): string => [s.source, s.medium, s.campaign, s.content, s.term, s.referrer, s.click].join("|");
const sourceOfKey = (k: string): VisitSource => {
  const [source = "", medium = "", campaign = "", content = "", term = "", referrer = "", click = ""] = k.split("|");
  return { source, medium, campaign, content, term, referrer, click };
};

export interface EstimatePage {
  surface: string;
  code: string;
  day: string;
  at: number;
  host: string;
  path: string;
  src: VisitSource;
  /** `''` unknown, null where the site does not look countries up. */
  country: string | null;
  region: string;
  visitId?: number | null;
  /** Null where devices are not counted for it. */
  device?: DeviceWords | null;
}

/**
 * An action takes the visit out of the bounces; a report of the visit's last page adds that page's time to its
 * length. Neither starts a visit or makes a visitor.
 */
export interface EstimateMark {
  kind: "action" | "report";
  surface: string;
  code: string;
  day: string;
  at: number;
  path: string;
  name?: string;
  /** Visible milliseconds. */
  ms?: number;
}
export type EstimateItem = EstimatePage | EstimateMark;
const isMark = (i: EstimateItem): i is EstimateMark => "kind" in i;

export interface OpenVisit {
  /** Null until the flush that inserts it commits. */
  row: number | null;
  startedAt: number;
  lastAt: number;
  pages: number;
  actions: number;
  /** At most 50. */
  pathCount: number;
  lastPath: string;
  host: string;
  entry: string;
  exitHost: string;
  exit: string;
  srcKey: string;
  /** Null: not looked up. */
  country: string | null;
  region: string;
  visitId: number | null;
  /** The seconds a report gave its last page: a later page takes them back from its gap. */
  tail: number;
}

export interface CodeState {
  dayNumber: number;
  /** At most 50, for a page's visitors. */
  seen: string[];
  /** At most 20, for a source's visitors. */
  sources: string[];
  open: OpenVisit | null;
}

export interface RestoredRow {
  id: number;
  surface: string;
  dayNumber: number;
  startedAt: number;
  lastAt: number;
  pages: number;
  actions: number;
  seconds: number;
  host: string;
  entry: string;
  exit: string;
  paths: string[];
  src: VisitSource;
  country: string;
  region: string;
  visitId: number | null;
}

export interface DayDelta {
  surface: string;
  day: string;
  visitors: number;
  visits: number;
  bounces: number;
  seconds: number;
  pages: number;
}
export interface PageDelta {
  surface: string;
  day: string;
  host: string;
  path: string;
  visitors: number;
  entries: number;
  entryBounces: number;
  entrySeconds: number;
  exits: number;
}
export interface SourceDelta {
  surface: string;
  day: string;
  src: VisitSource;
  visitors: number;
  visits: number;
  bounces: number;
  seconds: number;
}
export interface PlaceDelta {
  surface: string;
  day: string;
  country: string;
  region: string;
  visitors: number;
  visits: number;
  bounces: number;
  seconds: number;
}

export interface TouchedVisit {
  surface: string;
  day: string;
  dayNumber: number;
  visit: OpenVisit;
  src: VisitSource;
  /** All of them for a new row. */
  paths: string[];
  pathSecs: number[];
  /** At most 20 in all. */
  actions: string[];
  actionSecs: number[];
  pages: EstimatePage[];
  device: DeviceWords | null;
}

export interface EstimatePlan {
  days: Map<string, DayDelta>;
  pages: Map<string, PageDelta>;
  sources: Map<string, SourceDelta>;
  places: Map<string, PlaceDelta>;
  inserts: TouchedVisit[];
  updates: TouchedVisit[];
  /** Counted as views only because the day's codes are full. */
  full: Map<string, { surface: string; day: string; n: number }>;
  actionSources: Map<EstimateMark, VisitSource>;
  commit(ids: ReadonlyMap<string, number>): void;
}

export const rowKey = (surface: string, dayNumber: number, startedAt: number): string => `${surface}|${dayNumber}|${startedAt}`;

const surfaceMap = (surface: string): Map<string, CodeState> => {
  let m = VISITORS.surfaces.get(surface);
  if (!m) {
    m = new Map();
    VISITORS.surfaces.set(surface, m);
  }
  return m;
};

export function heldCode(surface: string, code: string, day: string): CodeState | undefined {
  if (VISITORS.day !== day) return undefined;
  return VISITORS.surfaces.get(surface)?.get(code);
}

export function missingCodes(pages: readonly EstimateItem[]): Array<{ surface: string; day: string; code: string; dayNumber: number }> {
  const out = new Map<string, { surface: string; day: string; code: string; dayNumber: number }>();
  for (const p of pages) {
    const key = `${p.surface}|${p.day}|${p.code}`;
    if (out.has(key) || heldCode(p.surface, p.code, p.day)) continue;
    out.set(key, { surface: p.surface, day: p.day, code: p.code, dayNumber: dayNumberOf(p.code) });
  }
  return [...out.values()];
}

export function restoreCode(rows: readonly RestoredRow[]): CodeState {
  const sorted = [...rows].sort((a, b) => a.startedAt - b.startedAt);
  const seen: string[] = [];
  const sources: string[] = [];
  for (const r of sorted) {
    for (const p of r.paths) if (!seen.includes(p) && seen.length < ESTIMATE_LIMITS.paths) seen.push(p);
    const k = sourceKeyOf(r.src);
    if (!sources.includes(k) && sources.length < ESTIMATE_LIMITS.sources) sources.push(k);
  }
  const last = sorted.at(-1)!;
  return {
    dayNumber: last.dayNumber,
    seen,
    sources,
    open: {
      row: last.id,
      startedAt: last.startedAt,
      lastAt: last.lastAt,
      pages: last.pages,
      actions: last.actions,
      pathCount: last.paths.length,
      lastPath: last.paths.at(-1) ?? last.exit,
      host: last.host,
      entry: last.entry,
      // A row keeps the host its visit began on; the page it ended on is taken to be on the same host.
      exitHost: last.host,
      exit: last.exit,
      srcKey: sourceKeyOf(last.src),
      country: last.country,
      region: last.region,
      visitId: last.visitId,
      tail: Math.max(0, last.seconds - Math.round((last.lastAt - last.startedAt) / 1000)),
    },
  };
}

const copyCode = (c: CodeState): CodeState => ({ dayNumber: c.dayNumber, seen: [...c.seen], sources: [...c.sources], open: c.open ? { ...c.open } : null });

/** One copy of each string, so a hundred thousand open visits share their words. */
const words = new Map<string, string>();
function shared(s: string): string {
  const held = words.get(s);
  if (held !== undefined) return held;
  if (words.size < 100_000) words.set(s, s);
  return s;
}

/** Pages of a day before the memory's are left to the views alone. */
export function planEstimate(items: readonly EstimateItem[], restored: ReadonlyMap<string, RestoredRow[]> = new Map()): EstimatePlan {
  const days = new Map<string, DayDelta>();
  const pageDeltas = new Map<string, PageDelta>();
  const sourceDeltas = new Map<string, SourceDelta>();
  const full = new Map<string, { surface: string; day: string; n: number }>();
  const staged = new Map<string, { surface: string; code: string; state: CodeState; fresh: boolean }>();
  const touched = new Map<OpenVisit, TouchedVisit>();
  let memoryDay = VISITORS.day;
  let size = VISITORS.size;

  const dayOf = (surface: string, day: string) => {
    const k = `${surface}|${day}`;
    let d = days.get(k);
    if (!d) days.set(k, (d = { surface, day, visitors: 0, visits: 0, bounces: 0, seconds: 0, pages: 0 }));
    return d;
  };
  const pageOf = (surface: string, day: string, host: string, path: string) => {
    const k = `${surface}|${day}|${host}|${path}`;
    let d = pageDeltas.get(k);
    if (!d) pageDeltas.set(k, (d = { surface, day, host, path, visitors: 0, entries: 0, entryBounces: 0, entrySeconds: 0, exits: 0 }));
    return d;
  };
  const sourceOf = (surface: string, day: string, srcKey: string) => {
    const k = `${surface}|${day}|${srcKey}`;
    let d = sourceDeltas.get(k);
    if (!d) sourceDeltas.set(k, (d = { surface, day, src: sourceOfKey(srcKey), visitors: 0, visits: 0, bounces: 0, seconds: 0 }));
    return d;
  };
  const placeDeltas = new Map<string, PlaceDelta>();
  // A page the site does not look up moves a place nowhere.
  const nowhere: PlaceDelta = { surface: "", day: "", country: "", region: "", visitors: 0, visits: 0, bounces: 0, seconds: 0 };
  const placeOf = (surface: string, day: string, country: string | null, region: string) => {
    if (country === null) return { ...nowhere };
    const k = `${surface}|${day}|${country}|${region}`;
    let d = placeDeltas.get(k);
    if (!d) placeDeltas.set(k, (d = { surface, day, country, region, visitors: 0, visits: 0, bounces: 0, seconds: 0 }));
    return d;
  };

  const actionSources = new Map<EstimateMark, VisitSource>();
  const touch = (o: OpenVisit, surface: string, day: string, dayNumber: number): TouchedVisit => {
    let t = touched.get(o);
    if (!t) touched.set(o, (t = { surface, day, dayNumber, visit: o, src: sourceOfKey(o.srcKey), paths: [], pathSecs: [], actions: [], actionSecs: [], pages: [], device: null }));
    return t;
  };

  for (const raw of [...items].sort((a, b) => a.at - b.at)) {
    if (memoryDay !== null && raw.day < memoryDay) continue;
    if (memoryDay !== raw.day) {
      // Yesterday's codes mean nothing now: their salt is gone.
      memoryDay = raw.day;
      staged.clear();
      size = 0;
    }
    const key = `${raw.surface}|${raw.code}`;
    let entry = staged.get(key);
    if (!entry) {
      const held = heldCode(raw.surface, raw.code, raw.day);
      const rows = held ? undefined : restored.get(`${raw.surface}|${raw.day}|${raw.code}`);
      if (held) entry = { surface: raw.surface, code: raw.code, state: copyCode(held), fresh: false };
      else if (rows?.length) entry = { surface: raw.surface, code: raw.code, state: restoreCode(rows), fresh: true };
      // An action or a report never makes a visitor: only a page does.
      else if (isMark(raw)) continue;
      else {
        const p = raw;
        if (size >= ESTIMATE_LIMITS.codes) {
          const fk = `${p.surface}|${p.day}`;
          const f = full.get(fk) ?? { surface: p.surface, day: p.day, n: 0 };
          f.n += 1;
          full.set(fk, f);
          continue;
        }
        entry = { surface: p.surface, code: p.code, state: { dayNumber: dayNumberOf(p.code), seen: [], sources: [], open: null }, fresh: true };
        dayOf(p.surface, p.day).visitors += 1;
        placeOf(p.surface, p.day, p.country, p.region).visitors += 1;
      }
      if (entry.fresh) size += 1;
      staged.set(key, entry);
    }
    const st = entry.state;
    if (isMark(raw)) {
      const o = st.open;
      if (!o) continue;
      const move = (field: "bounces" | "seconds", n: number) => {
        dayOf(raw.surface, raw.day)[field] += n;
        sourceOf(raw.surface, raw.day, o.srcKey)[field] += n;
        placeOf(raw.surface, raw.day, o.country, o.region)[field] += n;
        pageOf(raw.surface, raw.day, o.host, o.entry)[field === "bounces" ? "entryBounces" : "entrySeconds"] += n;
      };
      if (raw.kind === "action") {
        // An action within the visit: on its row, and the visit is no longer a bounce (as Plausible counts it).
        if (raw.at < o.startedAt || raw.at - o.lastAt > ESTIMATE_LIMITS.idleMs) continue;
        actionSources.set(raw, sourceOfKey(o.srcKey));
        const t = touch(o, raw.surface, raw.day, st.dayNumber);
        if (o.pages === 1 && o.actions === 0) move("bounces", -1);
        if (o.actions < ESTIMATE_LIMITS.actions) {
          t.actions.push(shared(raw.name ?? ""));
          t.actionSecs.push(Math.max(0, Math.round((raw.at - o.startedAt) / 1000)));
        }
        o.actions += 1;
        continue;
      }
      // A report of an earlier page, or one later than the longest a page's time can be, is not the visit's end.
      if (raw.path !== o.exit || raw.at < o.lastAt || raw.at - o.lastAt > 2 * ESTIMATE_LIMITS.idleMs) continue;
      const secs = Math.min(ESTIMATE_LIMITS.idleMs / 1000, Math.round((raw.ms ?? 0) / 1000));
      if (secs <= o.tail) continue;
      move("seconds", secs - o.tail);
      o.tail = secs;
      touch(o, raw.surface, raw.day, st.dayNumber);
      continue;
    }
    const p = { ...raw, host: shared(raw.host), path: shared(raw.path) };
    if (!st.seen.includes(p.path)) {
      if (st.seen.length < ESTIMATE_LIMITS.paths) st.seen.push(p.path);
      pageOf(p.surface, p.day, p.host, p.path).visitors += 1;
    }
    const o = st.open;
    const day = dayOf(p.surface, p.day);
    day.pages += 1;
    if (o && p.at - o.lastAt <= ESTIMATE_LIMITS.idleMs) {
      // The gap since the page before, less what that page's report already added.
      const secs = Math.max(0, Math.round((p.at - o.lastAt) / 1000) - o.tail);
      o.tail = 0;
      const src = sourceOf(p.surface, p.day, o.srcKey);
      const place = placeOf(p.surface, p.day, o.country, o.region);
      const entryRow = pageOf(p.surface, p.day, o.host, o.entry);
      day.seconds += secs;
      src.seconds += secs;
      place.seconds += secs;
      entryRow.entrySeconds += secs;
      if (o.pages === 1 && o.actions === 0) {
        day.bounces -= 1;
        src.bounces -= 1;
        place.bounces -= 1;
        entryRow.entryBounces -= 1;
      }
      pageOf(p.surface, p.day, o.exitHost, o.exit).exits -= 1;
      pageOf(p.surface, p.day, p.host, p.path).exits += 1;
      const t = touch(o, p.surface, p.day, st.dayNumber);
      // The page as the flush gave it: its remembered visit's id is filled on it once the visits are written.
      t.pages.push(raw);
      o.pages += 1;
      o.lastAt = Math.max(o.lastAt, p.at);
      o.exit = p.path;
      o.exitHost = p.host;
      if (o.pathCount < ESTIMATE_LIMITS.paths && o.lastPath !== p.path) {
        t.paths.push(p.path);
        t.pathSecs.push(Math.max(0, Math.round((p.at - o.startedAt) / 1000)));
        o.pathCount += 1;
        o.lastPath = p.path;
      }
      continue;
    }
    const srcKey = shared(sourceKeyOf(p.src));
    const opened: OpenVisit = {
      row: null,
      startedAt: p.at,
      lastAt: p.at,
      pages: 1,
      actions: 0,
      pathCount: 1,
      lastPath: p.path,
      host: p.host,
      entry: p.path,
      exitHost: p.host,
      exit: p.path,
      srcKey,
      country: p.country,
      region: shared(p.region),
      visitId: null,
      tail: 0,
    };
    st.open = opened;
    touched.set(opened, {
      surface: p.surface,
      day: p.day,
      dayNumber: st.dayNumber,
      visit: opened,
      src: { ...p.src },
      paths: [p.path],
      pathSecs: [0],
      actions: [],
      actionSecs: [],
      pages: [raw],
      device: p.device ?? null,
    });
    day.visits += 1;
    day.bounces += 1;
    const place = placeOf(p.surface, p.day, p.country, p.region);
    place.visits += 1;
    place.bounces += 1;
    const src = sourceOf(p.surface, p.day, srcKey);
    src.visits += 1;
    src.bounces += 1;
    if (!st.sources.includes(srcKey)) {
      if (st.sources.length < ESTIMATE_LIMITS.sources) st.sources.push(srcKey);
      src.visitors += 1;
    }
    const row = pageOf(p.surface, p.day, p.host, p.path);
    row.entries += 1;
    row.entryBounces += 1;
    row.exits += 1;
  }

  const all = [...touched.values()];
  return {
    days,
    pages: pageDeltas,
    sources: sourceDeltas,
    places: placeDeltas,
    inserts: all.filter((t) => t.visit.row === null),
    updates: all.filter((t) => t.visit.row !== null),
    full,
    actionSources,
    commit(ids) {
      if (memoryDay !== VISITORS.day) {
        VISITORS.surfaces.clear();
        VISITORS.size = 0;
        VISITORS.day = memoryDay;
        words.clear();
      }
      for (const t of all) {
        if (t.visit.row === null) t.visit.row = ids.get(rowKey(t.surface, t.dayNumber, t.visit.startedAt)) ?? null;
        t.visit.visitId ??= t.pages.find((p) => p.visitId)?.visitId ?? null;
      }
      for (const { surface, code, state, fresh } of staged.values()) {
        const m = surfaceMap(surface);
        if (fresh && !m.has(code)) VISITORS.size += 1;
        m.set(code, state);
      }
    },
  };
}

/** No code, no address. For a row already written, only what this batch adds to it (the update appends). */
export function visitRowOf(t: TouchedVisit): Record<string, unknown> {
  const o = t.visit;
  return {
    id: o.row,
    site_id: t.surface,
    day: t.day,
    day_number: t.dayNumber,
    started_at: new Date(o.startedAt).toISOString(),
    last_at: new Date(o.lastAt).toISOString(),
    host: o.host,
    entry: o.entry,
    exit: o.exit,
    paths: t.paths,
    path_secs: t.pathSecs,
    actions: t.actions,
    action_secs: t.actionSecs,
    pages: o.pages,
    seconds: Math.max(0, Math.round((o.lastAt - o.startedAt) / 1000)) + o.tail,
    bounced: o.pages === 1 && o.actions === 0,
    device: t.device?.device ?? "",
    browser: t.device?.browser ?? "",
    os: t.device?.os ?? "",
    source: t.src.source,
    medium: t.src.medium,
    campaign: t.src.campaign,
    content: t.src.content,
    term: t.src.term,
    referrer_host: t.src.referrer,
    click_kind: t.src.click,
    country: o.country ?? "",
    region: o.region,
    visit_id: o.visitId ?? t.pages.find((p) => p.visitId)?.visitId ?? null,
  };
}

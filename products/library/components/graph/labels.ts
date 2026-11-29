/**
 * Words on the map: what a label says and which labels earn a place. Pure, so
 * `scene.ts` can clean and disambiguate titles and `canvas.ts` can place them like a cartographer, the
 * most important first, a collision skipped and never squeezed. Titles are cleaned for the map only; the
 * data keeps the full one.
 */

/** The most labels one view carries. */
export const LABEL_BUDGET = 40;
/** A title is cut at a word boundary near this many characters. */
export const TITLE_MAX = 28;
/** A page with at least this many links is a hub: a heavier weight and a stronger ink. */
export const HUB_DEGREE = 6;

/** A rectangle in the view's pixels: left, top, right, bottom. */
export type LabelBox = [number, number, number, number];

const NOISE = /^(?:sources?|notes?|draft|wip|archive|archived|old)\s*[:|]\s+|^copy of\s+/i;
const SEPARATOR = " › ";

/** A title as the map says it: noise prefixes gone, spaces collapsed, cut at a word boundary with an ellipsis. */
export function cleanTitle(title: string, max = TITLE_MAX): string {
  let text = title.replace(/\s+/g, " ").trim();
  // A prefix goes only when something is left after it.
  for (let i = 0; i < 3; i++) {
    const rest = text.replace(NOISE, "");
    if (rest === text || !rest.trim()) break;
    text = rest.trim();
  }
  if (text.length <= max) return text;
  const room = max - 1;
  const space = text.lastIndexOf(" ", room);
  const cut = space >= room * 0.55 ? space : room;
  return `${text.slice(0, cut).replace(/[\s,;:.\-–]+$/, "")}…`;
}

export interface LabelEntry {
  key: string;
  title: string;
  /** Parent titles, nearest first, ending at the space's name. */
  ancestors: string[];
}

/**
 * The map's name for each entry. A name repeated across branches or spaces takes its nearest parent that
 * tells the copies apart ("Sales › Brochures"); one that stands alone is only cleaned.
 */
export function disambiguate(entries: LabelEntry[]): Map<string, string> {
  const out = new Map<string, string>();
  const groups = new Map<string, LabelEntry[]>();
  for (const e of entries) {
    const base = cleanTitle(e.title);
    out.set(e.key, base);
    const g = groups.get(base.toLowerCase());
    if (g) g.push(e);
    else groups.set(base.toLowerCase(), [e]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const base = out.get(group[0]!.key)!;
    const depth = Math.max(...group.map((e) => e.ancestors.length));
    const at = (e: LabelEntry, d: number) => {
      const a = e.ancestors[d];
      return a && a.toLowerCase() !== base.toLowerCase() ? `${cleanTitle(a, 16)}${SEPARATOR}${base}` : base;
    };
    // The nearest depth that separates every copy; failing that, the one that separates the most.
    let best = 0;
    let bestCount = 0;
    for (let d = 0; d < depth; d++) {
      const count = new Set(group.map((e) => at(e, d))).size;
      if (count > bestCount) {
        best = d;
        bestCount = count;
      }
      if (count === group.length) break;
    }
    for (const e of group) out.set(e.key, at(e, best));
  }
  return out;
}

export interface PriorityInput {
  /** Distinct pages linked to or from. */
  degree: number;
  /** Link distance from the focus (0 the focus); null when nothing is in focus. */
  hops: number | null;
  /** Whether a query lit it; null when there is no query. */
  match: boolean | null;
}

/** Degree × nearness to the focus × query match: the order labels are tried in. */
export function labelPriority({ degree, hops, match }: PriorityInput): number {
  const nearness = hops === null ? 1 : hops === 0 ? 8 : hops === 1 ? 3 : hops === 2 ? 1.5 : 0.25;
  const query = match === null ? 1 : match ? 3 : 0.5;
  return (1 + Math.max(0, degree)) * nearness * query;
}

export const boxesOverlap = (a: LabelBox, b: LabelBox) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

export interface LabelCandidate {
  key: string;
  priority: number;
  /** Where it could go, best first; asked for only when it is its turn, since measuring text costs. */
  spots: () => LabelBox[];
}

export interface LabelPlacement {
  key: string;
  box: LabelBox;
  /** Which of its spots was taken. */
  spot: number;
}

/**
 * Greedy placement: highest priority first, each at its first spot that fits the view and misses what is
 * already taken; a label with no such spot is skipped, never squeezed. Stops at the budget. Placed boxes
 * are added to `taken`, so what is placed next sees them.
 */
export function placeGreedy(candidates: LabelCandidate[], taken: LabelBox[], opts: { budget?: number; fits?: (b: LabelBox) => boolean } = {}): LabelPlacement[] {
  const budget = opts.budget ?? LABEL_BUDGET;
  const fits = opts.fits ?? (() => true);
  const order = candidates.map((c, i) => [c, i] as const).sort((a, b) => b[0].priority - a[0].priority || a[1] - b[1]);
  const placed: LabelPlacement[] = [];
  for (const [c] of order) {
    if (placed.length >= budget) break;
    const spots = c.spots();
    for (let spot = 0; spot < spots.length; spot++) {
      const box = spots[spot]!;
      if (!fits(box) || taken.some((t) => boxesOverlap(box, t))) continue;
      taken.push(box);
      placed.push({ key: c.key, box, spot });
      break;
    }
  }
  return placed;
}

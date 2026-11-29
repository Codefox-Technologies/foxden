/**
 * The graph's view as a link: the lens, the query, the focused page, the pinned
 * pages and the view live in the URL, so a view is something to send and Back works. Pure: it reads and writes
 * `URLSearchParams` and nothing else. The default of each part is left out, so an untouched graph has a bare URL.
 */
export const LENSES = ["atlas", "focus", "path", "tend", "replay"] as const;
export type Lens = (typeof LENSES)[number];

export const VIEWS = ["map", "3d", "list"] as const;
export type View = (typeof VIEWS)[number];

export interface GraphUrlState {
  lens: Lens;
  q: string;
  /** A page's id. */
  focus?: string;
  /** Pages' ids, in the order pinned; two are a path. */
  pins: string[];
  view: View;
}

export const DEFAULT_STATE: GraphUrlState = { lens: "atlas", q: "", pins: [], view: "map" };

/** The parameters this module owns; `toParams` leaves every other one in `base` alone. */
export const GRAPH_PARAMS = ["lens", "q", "focus", "pin", "view"] as const;

const MAX_PINS = 8;
const MAX_QUERY = 500;
const MAX_ID = 200;

type Readable = Pick<URLSearchParams, "get" | "getAll">;

const oneOf = <T extends string>(list: readonly T[], v: string | null, fallback: T): T => (list as readonly string[]).includes(v ?? "") ? (v as T) : fallback;
const cleanId = (v: string | null | undefined): string | undefined => {
  const s = (v ?? "").trim();
  return s && s.length <= MAX_ID ? s : undefined;
};

/** Read a view from a search string or parameters. Anything unreadable falls back to the default for that part. */
export function fromParams(input: string | Readable | null | undefined): GraphUrlState {
  const p: Readable = typeof input === "string" ? new URLSearchParams(input) : (input ?? new URLSearchParams());
  const pins: string[] = [];
  for (const v of p.getAll("pin")) {
    const id = cleanId(v);
    if (id && !pins.includes(id) && pins.length < MAX_PINS) pins.push(id);
  }
  const focus = cleanId(p.get("focus"));
  return {
    lens: oneOf(LENSES, p.get("lens"), "atlas"),
    q: (p.get("q") ?? "").slice(0, MAX_QUERY),
    ...(focus ? { focus } : {}),
    pins,
    view: oneOf(VIEWS, p.get("view"), "map"),
  };
}

/**
 * The parameters for a view. With `base` (the page's current parameters) every parameter this module does not own
 * is kept, so a graph opened with something else in its URL does not lose it.
 */
export function toParams(state: GraphUrlState, base?: string | URLSearchParams): URLSearchParams {
  const out = new URLSearchParams(base ?? "");
  for (const k of GRAPH_PARAMS) out.delete(k);
  if (state.lens !== "atlas") out.set("lens", state.lens);
  if (state.q.trim()) out.set("q", state.q.trim());
  if (state.focus) out.set("focus", state.focus);
  for (const id of state.pins) out.append("pin", id);
  if (state.view !== "map") out.set("view", state.view);
  return out;
}

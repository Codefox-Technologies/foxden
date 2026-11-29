/**
 * Focus and context: how strongly each node is drawn given the
 * page in focus, the links around it and the nodes a query lit. Pure: it takes the adjacency as lists of
 * indexes and returns one number per node, so `canvas.ts` only has to apply it and this file can hold it.
 *
 * | Item | Strength |
 * | Focused, or pinned | 1 |
 * | One link away | 0.85 |
 * | Two away | 0.45 |
 * | A query match | 0.7 |
 * | Everything else | 0.12, grey |
 *
 * With no focus and no query nothing recedes: every node is 1, the map at rest.
 */
import { fromOklch, mix, oklch } from "./palette";

export const STRENGTH = { focus: 1, one: 0.85, two: 0.45, match: 0.7, rest: 0.12 } as const;

export interface GradientInput {
  /** How many nodes there are. */
  count: number;
  /** Each node's neighbours, both directions merged. */
  adjacency: ArrayLike<ArrayLike<number>>;
  /** The node in focus (hovered or chosen), or null. */
  focus: number | null;
  /** 1 where a query matches, per node; null when there is no query. */
  match?: ArrayLike<number> | null;
  /** Pinned nodes: drawn at full strength. */
  pins?: Iterable<number>;
}

/** Link distance from `from`, up to `max` (-1 for a node further away). */
export function hopsFrom(adjacency: ArrayLike<ArrayLike<number>>, count: number, from: number, max = 2): Int8Array {
  const hops = new Int8Array(count).fill(-1);
  if (from < 0 || from >= count) return hops;
  hops[from] = 0;
  let edge = [from];
  for (let h = 1; h <= max; h++) {
    const next: number[] = [];
    for (const u of edge) {
      const around = adjacency[u];
      if (!around) continue;
      for (let k = 0; k < around.length; k++) {
        const v = around[k]!;
        if (v >= 0 && v < count && hops[v] === -1) {
          hops[v] = h;
          next.push(v);
        }
      }
    }
    edge = next;
  }
  return hops;
}

/** Whether anything recedes at all: a focus or a query is in play. */
export const isFading = (focus: number | null, match?: ArrayLike<number> | null): boolean => focus !== null || !!match;

/** Each node's strength, 0 to 1. */
export function nodeStrength({ count, adjacency, focus, match = null, pins = [] }: GradientInput): Float32Array {
  const out = new Float32Array(count);
  if (!isFading(focus, match)) return out.fill(1);
  out.fill(STRENGTH.rest);
  if (match) for (let i = 0; i < count; i++) if (match[i]) out[i] = STRENGTH.match;
  if (focus !== null) {
    const hops = hopsFrom(adjacency, count, focus, 2);
    for (let i = 0; i < count; i++) {
      const s = hops[i] === 0 ? STRENGTH.focus : hops[i] === 1 ? STRENGTH.one : hops[i] === 2 ? STRENGTH.two : 0;
      if (s > out[i]!) out[i] = s;
    }
  }
  for (const p of pins) if (p >= 0 && p < count) out[p] = STRENGTH.focus;
  return out;
}

/**
 * A colour at a strength, over the canvas: its chroma goes first (below `one` it greys toward its own
 * lightness), then the whole fades into the canvas, so the rest is a quiet grey field and never a colour.
 */
export function strengthColour(colour: string, strength: number, canvas: string): string {
  // The focus and what it links to keep their full colour: on the dark stage a neighbour sunk even a little
  // toward the ground reads as mud, not as one step away. Only what is further recedes.
  if (strength >= STRENGTH.one) return colour;
  // Its own lightness with the chroma taken out (OKLCH, palette.ts): the grey it would be.
  const grey = fromOklch(oklch(colour).l, 0, 0);
  const keep = Math.min(1, Math.max(0, (strength - STRENGTH.rest) / (STRENGTH.one - STRENGTH.rest)));
  const toned = mix(colour, grey, keep);
  return mix(toned, canvas, strength);
}

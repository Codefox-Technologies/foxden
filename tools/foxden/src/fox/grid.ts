/** Pure grid transforms for the fox mark, ported from
 * the original render script per PRD Appendix C: quantize →
 * downsample-by-mode (ink bias) → exposed-ink flood-fill flip. */

/** The seven palette roles, plus two the exposed-ink pass adds. */
export type Role =
  | "accent"
  | "shadow"
  | "highlight"
  | "ear"
  | "ruff"
  | "ruffsh"
  | "ink"
  // `flipExposedInk` recolours an exposed black component wholesale (§9.5).
  | "ink_flipped"
  // `strokeExposedInk` keeps the black and rings it in ruff: reads on either theme.
  | "ink_stroke";

/** Roles in the source palette (all but the synthetic ones). */
export type PaletteRole = Exclude<Role, "ink_flipped" | "ink_stroke">;

export type Grid = (Role | null)[][];

/** role -> rgb, the seven opaque colours in PRD §9.1 / Appendix C. */
export const PALETTE: Readonly<Record<PaletteRole, readonly [number, number, number]>> = {
  accent: [0xe9, 0x84, 0x3a],
  shadow: [0xd6, 0x66, 0x38],
  highlight: [0xf7, 0xa2, 0x55],
  ear: [0x78, 0x38, 0x22],
  ruff: [0xdf, 0xdf, 0xe2],
  ruffsh: [0xb4, 0xb4, 0xb6],
  ink: [0x00, 0x00, 0x00],
};

/** Order matters: it is the tie-break when two roles are equidistant. */
const PALETTE_ROLES: readonly PaletteRole[] = [
  "accent",
  "shadow",
  "highlight",
  "ear",
  "ruff",
  "ruffsh",
  "ink",
];

/** Nearest role by squared RGB distance; alpha < 128 is null (Python `snap`). */
export function quantize(r: number, g: number, b: number, a: number): PaletteRole | null {
  if (a < 128) return null;
  let best: PaletteRole = "accent";
  let bestDist = Infinity;
  for (const role of PALETTE_ROLES) {
    const [pr, pg, pb] = PALETTE[role];
    const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = role;
    }
  }
  return best;
}

/** Downsample by the mode role over each cell's footprint: not an average, so
 * facet edges stay sharp. A footprint < 50% covered becomes null; one (whole,
 * not just its covered part) >= `inkBias` ink becomes ink outright, overriding
 * the mode: that is what stops the eyes averaging away at small sizes. */
export function downsampleByMode(
  roles: readonly (PaletteRole | null)[][],
  outWidth: number,
  outHeight: number,
  inkBias: number,
): Grid {
  const srcHeight = roles.length;
  const srcWidth = srcHeight > 0 ? roles[0]!.length : 0;
  const grid: Grid = [];
  for (let cy = 0; cy < outHeight; cy++) {
    const y0 = Math.floor((srcHeight * cy) / outHeight);
    const y1 = Math.floor((srcHeight * (cy + 1)) / outHeight);
    const row: (Role | null)[] = [];
    for (let cx = 0; cx < outWidth; cx++) {
      const x0 = Math.floor((srcWidth * cx) / outWidth);
      const x1 = Math.floor((srcWidth * (cx + 1)) / outWidth);

      const counts = new Map<PaletteRole, number>();
      let total = 0;
      for (let y = y0; y < y1; y++) {
        const srcRow = roles[y]!;
        for (let x = x0; x < x1; x++) {
          total++;
          const role = srcRow[x]!;
          if (role !== null) counts.set(role, (counts.get(role) ?? 0) + 1);
        }
      }

      let coverage = 0;
      for (const count of counts.values()) coverage += count;
      if (coverage === 0 || coverage < total * 0.5) {
        row.push(null);
        continue;
      }

      const inkCount = counts.get("ink") ?? 0;
      if (inkCount >= total * inkBias) {
        row.push("ink");
        continue;
      }

      // Mode; first encountered wins ties (Python's stable most_common()).
      let bestRole: PaletteRole | null = null;
      let bestCount = -1;
      for (const [role, count] of counts) {
        if (count > bestCount) {
          bestCount = count;
          bestRole = role;
        }
      }
      row.push(bestRole);
    }
    grid.push(row);
  }
  return grid;
}

const NEIGHBORS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** Flood-fill (4-connected) every "ink" component: one touching a transparent
 * cell or the edge is exposed and flips to "ink_flipped"; an enclosed one (the
 * eyes) stays "ink". */
export function flipExposedInk(input: Grid): Grid {
  const height = input.length;
  const width = height > 0 ? (input[0]?.length ?? 0) : 0;
  const grid: Grid = input.map((row) => row.slice());
  const seen = new Uint8Array(width * height);

  for (let sy = 0; sy < height; sy++) {
    for (let sx = 0; sx < width; sx++) {
      const startIdx = sy * width + sx;
      if (grid[sy]![sx] !== "ink" || seen[startIdx]) continue;

      const comp: number[] = [startIdx];
      seen[startIdx] = 1;
      let exposed = false;
      let head = 0;
      while (head < comp.length) {
        const idx = comp[head++]!;
        const x = idx % width;
        const y = (idx - x) / width;
        for (const [dx, dy] of NEIGHBORS) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
            exposed = true;
            continue;
          }
          const nIdx = ny * width + nx;
          const v = grid[ny]![nx];
          if (v === null) {
            exposed = true;
          } else if (v === "ink" && !seen[nIdx]) {
            seen[nIdx] = 1;
            comp.push(nIdx);
          }
        }
      }
      if (exposed) {
        for (const idx of comp) {
          const x = idx % width;
          const y = (idx - x) / width;
          grid[y]![x] = "ink_flipped";
        }
      }
    }
  }
  return grid;
}

const NEIGHBORS_8: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

/** Like {@link flipExposedInk}, but an exposed component stays black and gets a
 * ruff stroke on the transparent cells ringing it, so the nose reads on a dark
 * terminal. 8-connected, so diagonal corners close; the eyes keep bare black. */
export function strokeExposedInk(input: Grid): Grid {
  const height = input.length;
  const width = height > 0 ? (input[0]?.length ?? 0) : 0;
  const grid: Grid = input.map((row) => row.slice());
  const seen = new Uint8Array(width * height);
  // Collect first, paint after: one stroke must not seed another's flood-fill.
  const strokeCells: number[] = [];

  for (let sy = 0; sy < height; sy++) {
    for (let sx = 0; sx < width; sx++) {
      const startIdx = sy * width + sx;
      if (grid[sy]![sx] !== "ink" || seen[startIdx]) continue;

      const comp: number[] = [startIdx];
      seen[startIdx] = 1;
      let exposed = false;
      let head = 0;
      while (head < comp.length) {
        const idx = comp[head++]!;
        const x = idx % width;
        const y = (idx - x) / width;
        for (const [dx, dy] of NEIGHBORS) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
            exposed = true;
            continue;
          }
          const v = grid[ny]![nx];
          if (v === null) {
            exposed = true;
          } else if (v === "ink" && !seen[ny * width + nx]) {
            seen[ny * width + nx] = 1;
            comp.push(ny * width + nx);
          }
        }
      }
      if (!exposed) continue;
      // Ring the component: every transparent 8-neighbour becomes stroke.
      for (const idx of comp) {
        const x = idx % width;
        const y = (idx - x) / width;
        for (const [dx, dy] of NEIGHBORS_8) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          if (grid[ny]![nx] === null) strokeCells.push(ny * width + nx);
        }
      }
    }
  }

  for (const idx of strokeCells) {
    const x = idx % width;
    const y = (idx - x) / width;
    grid[y]![x] = "ink_stroke";
  }
  return grid;
}

// Coat recolour: PRD §9.3, the species system.

/** The four coat roles. Ruff and ink are not species identity: recolouring
 * them muddies the mark. */
const COAT_ROLES: readonly PaletteRole[] = ["accent", "shadow", "highlight", "ear"];

type Rgb = readonly [number, number, number];

function rgbToHsl([r, g, b]: Rgb): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h, s, l];
}

function hueToChannel(p: number, q: number, t: number): number {
  const tn = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
  if (tn < 1 / 6) return p + (q - p) * 6 * tn;
  if (tn < 1 / 2) return q;
  if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
  return p;
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hueToChannel(p, q, h + 1 / 3) * 255),
    Math.round(hueToChannel(p, q, h) * 255),
    Math.round(hueToChannel(p, q, h - 1 / 3) * 255),
  ];
}

/** `#RRGGBB` → rgb, else null: a malformed token degrades to the Codefox coat. */
export function parseHex(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1]!, 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

/** The palette with the coat remapped to `accentHex` (PRD §9.3): the target's
 * hue and saturation, each role keeping its own lightness so the facet ordering
 * (ear darkest → highlight lightest) survives. Ruff and ink untouched; a null or
 * unparseable accent yields the base palette, right for the machine family. */
export function recoatPalette(
  accentHex: string | null,
): Readonly<Record<PaletteRole, Rgb>> {
  const target = accentHex === null ? null : parseHex(accentHex);
  if (target === null) return PALETTE;
  const [th, ts] = rgbToHsl(target);
  const recoated: Record<PaletteRole, Rgb> = { ...PALETTE };
  for (const role of COAT_ROLES) {
    const [, , l] = rgbToHsl(PALETTE[role]);
    recoated[role] = hslToRgb(th, ts, l);
  }
  return recoated;
}

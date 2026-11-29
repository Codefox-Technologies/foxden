/**
 * The graph's colours (design §7.4), every one a brand token
 * (`packages/brand/tokens/*.json`) or a derivation of tokens declared here, never a typed hex, and held by
 * `palette.test.ts`.
 *
 * The stage is dark in both page themes, a screen within the page: a radial ground whose greys take the claret's hue
 * (so it reads as the product's own night, not a neutral black), and a vignette of its rim. Three hues sit on it,
 * Library's teal turned in OKLCH by 0, -95 and +106 degrees and relit for dark (Teal L 0.78, Amber L 0.84, Iris
 * L 0.66), and a quiet neutral. A mark is a disc lit from the top (its fill runs from L+0.06 to L-0.06), with a
 * 1px rim a long step darker; a halo is drawn only round what is lit or pointed at. Claret is never a mark here:
 * the selection is the rail's pale claret (`railMark`) ring with a soft claret bloom.
 *
 * Shape is no longer a cue: every page is a disc. A space's kind is told by its territory's outline (team solid,
 * client matter dashed, from git dotted; canvas.ts) and by a glyph before its name. Every space is also named, so
 * nothing rests on colour alone.
 */
import core from "@/packages/brand/tokens/core.json";
import products from "@/packages/brand/tokens/products.json";

interface V9Product {
  accent: string;
  accentSoft: string;
  accentSoft2: string;
  accentLine: string;
  accentDeep: string;
  railMark: string;
  panel: string;
  ink: string;
  muted: string;
  line: string;
  lineStrong: string;
  controlLine: string;
  grey: { soft: string; ink: string; mark: string };
}
const v9 = core.v9;
const libraryProduct = (products as Array<{ id: string; accent?: { light: string }; v9?: V9Product }>).find((p) => p.id === "library")!;
const library = libraryProduct.v9!;

/** The tokens the graph is made from. */
export const TOKENS = {
  paper: v9.paper,
  ink: library.ink,
  muted: library.muted,
  /** The suite's ink on the dark ground (`--brand-den-ink-dark`): the stage's names. */
  inkDark: core.families.den.inkDark,
  /** The rail's pale claret mark: the selection's ring on the dark stage. */
  railMark: library.railMark,
  controlLine: library.controlLine,
  greySoft: library.grey.soft,
  /** The canon's neutral grey mark: a mark that is not a person, a status or the accent. */
  greyMark: library.grey.mark,
  /** Library's own teal, its accent before canon v9: the live graph's first hue, from which the other two turn. */
  teal: libraryProduct.accent!.light,
  accent: library.accent,
  accentSoft: library.accentSoft,
  accentSoft2: library.accentSoft2,
  accentLine: library.accentLine,
  /** The byline orange: named so the tests can keep the graph off it. */
  byline: core.families.machine.accent,
} as const;

/** `#rrggbb` or `rgba(r, g, b, a)` as four numbers (alpha 0 to 1). */
export function rgba(colour: string): [number, number, number, number] {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(colour);
  if (hex) return [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16), parseInt(hex[3]!, 16), 1];
  const fn = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(colour);
  if (fn) return [Number(fn[1]), Number(fn[2]), Number(fn[3]), fn[4] === undefined ? 1 : Number(fn[4])];
  throw new Error(`not a colour the graph draws: ${colour}`);
}

const hexOf = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`;

/**
 * `t` of `a` over `b` (0 is all `b`), as WebGL takes it: sigma reads hex and rgba, never a CSS
 * `color-mix`, so a dimmed or haloed colour is mixed here. It is CSS's `color-mix(in srgb, a t, b)`.
 */
export function mix(a: string, b: string, t: number): string {
  const x = rgba(a);
  const y = rgba(b);
  const c = (k: number) => Math.round(x[k]! * t + y[k]! * (1 - t));
  const alpha = Math.round((x[3] * t + y[3] * (1 - t)) * 1000) / 1000;
  return alpha >= 1 ? hexOf(c(0), c(1), c(2)) : `rgba(${c(0)}, ${c(1)}, ${c(2)}, ${alpha})`;
}

/**
 * A translucent colour as sigma's WebGL blends it: it draws with `ONE, ONE_MINUS_SRC_ALPHA` and never
 * multiplies a colour by its own alpha, so a translucent thread must be premultiplied to land as CSS
 * would draw it. Premultiplied, overlapping threads lay over each other as ink does on paper.
 */
export function premultiply(colour: string): string {
  const [r, g, b, a] = rgba(colour);
  if (a >= 1) return colour;
  return `rgba(${Math.round(r * a)}, ${Math.round(g * a)}, ${Math.round(b * a)}, ${a})`;
}

/** A colour at an opacity, for the 2D canvases the map's regions and names are drawn on (which blend as CSS does). */
export function withAlpha(colour: string, alpha: number): string {
  const [r, g, b] = rgba(colour);
  return `rgba(${r}, ${g}, ${b}, ${Math.round(alpha * 1000) / 1000})`;
}

const toLinear = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/** A colour in OKLCH: lightness 0 to 1, chroma, hue in degrees. */
export function oklch(colour: string): { l: number; c: number; h: number } {
  const [r, g, b] = rgba(colour).map((v, k) => (k < 3 ? toLinear(v) : v));
  const l = Math.cbrt(0.4122214708 * r! + 0.5363325363 * g! + 0.0514459929 * b!);
  const m = Math.cbrt(0.2119034982 * r! + 0.6806995451 * g! + 0.1073969566 * b!);
  const s = Math.cbrt(0.0883024619 * r! + 0.2817188376 * g! + 0.6299787005 * b!);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { l: L, c: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 };
}

const fromLinear = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/** The sRGB colour at an OKLCH point, its chroma eased down until it is inside sRGB. */
export function fromOklch(l: number, c: number, h: number): string {
  const at = (chroma: number) => {
    const a = chroma * Math.cos((h * Math.PI) / 180);
    const b = chroma * Math.sin((h * Math.PI) / 180);
    const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S, -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S];
  };
  let chroma = c;
  for (let i = 0; i < 60 && !at(chroma).every((v) => v >= -0.0005 && v <= 1.0005); i++) chroma *= 0.95;
  const [r, g, b] = at(chroma).map(fromLinear);
  return hexOf(r!, g!, b!);
}

/** A colour lightened in OKLCH: its lightness up by `by`, its hue and chroma kept. */
export function lighten(colour: string, by: number): string {
  const { l, c, h } = oklch(colour);
  return fromOklch(Math.min(1, l + by), c, h);
}

/** The claret's hue in degrees (about 6): the hue every grey of the stage takes. */
export const CLARET_HUE = Math.round(oklch(TOKENS.accent).h);

/**
 * The stage (OKLCH numbers, said once; `graph-stage.css` writes the same as `oklch()` and the test holds them):
 * a radial ground from `centre` to `rim`, an ellipse of 120% at 50% 40%, and a vignette of the rim from 0 to 60%
 * opacity over the outer 30%. The greys take the claret's hue.
 */
export const STAGE = {
  hue: CLARET_HUE,
  centre: { l: 0.235, c: 0.014 },
  rim: { l: 0.145, c: 0.01 },
  vignette: { from: 0.7, alpha: 0.6 },
} as const;
const stageColour = (p: { l: number; c: number }) => fromOklch(p.l, p.c, STAGE.hue);
const STAGE_CENTRE = stageColour(STAGE.centre);
const STAGE_RIM = stageColour(STAGE.rim);
/** Quiet words on the dark stage: the ink's own hue, quieter. */
const MUTED_DARK = fromOklch(0.76, 0.03, oklch(TOKENS.inkDark).h);
/** Fallen back while another page is lit: nodes and threads, at most 2:1 on the stage, so they read as receded. */
const DIMMED = fromOklch(0.34, 0.01, STAGE.hue);
/** The neutral: no space's colour, a quiet grey of the claret's hue. */
const NEUTRAL = fromOklch(0.65, 0.012, STAGE.hue);

/**
 * A space's territory under its pages: this share of its colour over the stage at its middle, easing to `edge`
 * (nothing) at its rim, with its outline at `line` (a big branch's outline alone, at `branch`).
 */
export const TERRITORY = { middle: 0.1, edge: 0, line: 0.22, branch: 0.14 } as const;

/** A node lit from the top: its fill runs from `top` lightness above its colour's to `bottom` below it (OKLCH). */
export const LIT = { top: 0.06, bottom: -0.06 } as const;
/** The same in the fill shader (shapes.ts), as a share of the colour's sRGB either way: the bottom stop the test measures. */
export const SHADE = 0.07;
/** A rim: a long step darker than the fill, at 60% of its chroma. */
export const RIM = { drop: 0.3, chroma: 0.6 } as const;
/** A halo: the hue at this opacity, this many times the node's radius, only on what is lit or pointed at. */
export const HALO = { alpha: 0.22, reach: 1.8 } as const;
/** The selection: a ring this wide in the rail's pale claret, over a bloom of claret. */
export const SELECTION = { ring: 2, bloom: 0.6, blur: 14 } as const;

/** The graph's ground and inks, all measured against the stage and against a territory on it. */
export const INSTRUMENT = {
  /** The stage's middle, what the colours mix toward. The rim and the vignette are `stageRim`. */
  canvas: STAGE_CENTRE,
  stageRim: STAGE_RIM,
  /** Names and "now". */
  ink: TOKENS.inkDark,
  /** Places' counts, a typed link's name, quiet words. */
  muted: MUTED_DARK,
  /** Fallen back: nodes and threads, toward the stage. */
  dimmed: DIMMED,
  /** A thread with no page colour to take (none today: every thread takes its page's). */
  edge: DIMMED,
  /** A typed link in the key: the muted ink's arrow (on the map, each wears its page's colour, arrowed). */
  typed: MUTED_DARK,
  /** Pages nothing links to and that link to nothing keep this much of their colour: present, quiet. */
  dust: 0.4,
  /** A space with no colour of its own, and everyone past an author view's first three. */
  neutral: NEUTRAL,
  /** A record's tile: a raised grey of the stage's hue, its product's mark in ink upon it, in the neutral's rim. */
  record: fromOklch(0.3, 0.012, STAGE.hue),
  recordRim: NEUTRAL,
  /** Written or changed by an agent: a ring, never a fill, in a pale cut of the neutral; ink is text and "now", never a marker. */
  ai: fromOklch(0.74, 0.012, STAGE.hue),
  /** Changed lately: its own colour lightened by this much OKLCH lightness, and a size up, so a glance finds where work is. */
  lately: 0.08,
  /** The page in hand: the rail's pale claret ring, and a bloom of claret (never claret as a mark). */
  select: TOKENS.railMark,
  accent: TOKENS.accent,
  accentSoft: TOKENS.accentSoft,
  accentSoft2: TOKENS.accentSoft2,
  accentLine: TOKENS.accentLine,
} as const;

/** The shapes a mark can take. Every 2D and 3D page is a disc now; the others stay so the shader and the globes compile. */
export const SHAPES = { disc: 0, square: 1, diamond: 2 } as const;
export type Shape = (typeof SHAPES)[keyof typeof SHAPES];

/** The three hues on the stage: Library's teal turned by `turn`, at a lightness and chroma (OKLCH), in slot order. */
const FAMILY = [
  { turn: 0, l: 0.78, c: 0.12 },
  { turn: -95, l: 0.84, c: 0.13 },
  { turn: 106, l: 0.66, c: 0.14 },
] as const;

/**
 * The three categorical slots, which the database stores as 1 to 3: teal, amber, iris. By type (0043), each space type
 * names its slot (`space_types.graph_slot`), a space from git wears the third, and a manager may choose one for a space.
 */
export const SLOTS = FAMILY.map(({ turn, l, c }) => fromOklch(l, c, (oklch(TOKENS.teal).h + turn + 360) % 360)) as unknown as readonly [string, string, string];
const SLOT_SHAPES: readonly Shape[] = [SHAPES.disc, SHAPES.disc, SHAPES.disc];
/** What a slot is called where a person chooses one. */
export const SLOT_NAMES: Record<number, string> = { 0: "None", 1: "Teal", 2: "Amber", 3: "Iris" };

/** A slot's colour (1 to 3); 0 or anything else is the neutral. */
export const slotColour = (slot: number): string => SLOTS[slot - 1] ?? INSTRUMENT.neutral;
/** A slot's shape: always the disc (a space's kind is its territory's outline, canvas.ts). */
export const slotShape = (slot: number): Shape => SLOT_SHAPES[slot - 1] ?? SHAPES.disc;

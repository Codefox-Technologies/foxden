/**
 * A room's look (design §11.7): an accent and a logo, and where they came from. The accent is a person's
 * or a brand's colour, so it is gated for contrast before it is worn: a port of the old data room's
 * `lib/color.mjs` (itself presit's derivation), moving only OKLCH lightness along the colour's own hue
 * until WCAG contrast holds on the page. The page is den canon v9's white paper (§4.3; the cream ground is
 * retired, §12), and a room with no look of its own wears a neutral, the chassis' ink (a company that
 * has set no brand must not wear Codefox's product colour), both read from the brand's tokens, never typed here.
 *
 * The source is recorded on the room (`look_source`): `manual` (set on the room by hand), `org` (the
 * organisation's brand: Library's own, lib/render/brand.ts, over the company's as Foxden Admin holds it,
 * ./look-sources/company.ts), `fennec` (the deal's company's brand kit, phase 2's Fennec deal rooms) or `none` (a
 * plain look). Each source is a module in ./look-sources; one that has nothing to give answers null, and the room
 * wears the plain look ("no brand set").
 */
import core from "@/packages/brand/tokens/core.json";
import { contrastRatio } from "@/packages/brand/src/contrast.mjs";
import type { DbOrTx } from "@/lib/db/client";
import type { LogoType, LookSource } from "@/lib/db/schema";
import { fennecLook } from "./look-sources/fennec";
import { manualLook } from "./look-sources/manual";
import { orgLook } from "./look-sources/org";

const den = core.families.den;
/** The visitor's page: den canon v9's white paper (§4.3). */
export const PAPER = core.v9.paper.toLowerCase();
export const WHITE = den.surfaceLight.toLowerCase();
export const DEN_INK = den.inkLight.toLowerCase();
/**
 * What a room wears when it has no colour of its own: the chassis' ink, a neutral, never a product's accent. It is
 * cut by the same gate as a company's colour (`deriveAccent(null)`), which it clears as it stands on white paper.
 */
export const NEUTRAL_ACCENT = DEN_INK;

const rgb01 = (h: string) => [0, 2, 4].map((i) => parseInt(h.replace("#", "").slice(i, i + 2), 16) / 255);
const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c: number) => {
  const v = Math.min(1, Math.max(0, c));
  return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
};

export function toOklch(h: string): [number, number, number] {
  const [r, g, b] = rgb01(h).map(lin) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360];
}

function oklchLin(L: number, C: number, H: number): [number, number, number] {
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

/** Hex at this L and hue; chroma is reduced (never the hue) until it fits sRGB. */
export function fromOklch(L: number, C: number, H: number): string {
  const ok = (c: number) => oklchLin(L, c, H).every((v) => v >= -1e-7 && v <= 1 + 1e-7);
  let lo = 0;
  let hi = C;
  if (!ok(hi)) {
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (ok(mid)) lo = mid;
      else hi = mid;
    }
    hi = lo;
  }
  return "#" + oklchLin(L, hi, H).map((v) => Math.round(gam(v) * 255).toString(16).padStart(2, "0")).join("");
}

/** WCAG contrast ratio: the suite's one copy (`packages/brand/src/contrast.mjs`). */
export const contrast = (x: string, y: string): number => contrastRatio(x, y);

/** The lightest cut along h's hue (moving OKLCH L only) that holds `ratio` on `ground`. */
export function gate(h: string, ground: string, ratio: number): string {
  if (contrast(h, ground) >= ratio) return h;
  const [L0, C, H] = toOklch(h);
  let lo = 0;
  let hi = L0;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (contrast(fromOklch(mid, C, H), ground) >= ratio) lo = mid;
    else hi = mid;
  }
  return fromOklch(lo, C, H);
}

export interface Accent {
  source: string;
  /** Large text, rules and marks: 3:1 on paper. */
  accent: string;
  /** Body-size text in the accent: 4.5:1 on paper. */
  ink: string;
  /** A button filled with it under white text: 4.5:1 against white. */
  fill: string;
  /** The accent as a band: light or dark text on it, whichever holds better. */
  bandText: "light" | "dark";
  /** Each role's ratio on what it is drawn against: paper, paper, white text on the fill, the band's text. */
  contrast: { accent: number; ink: number; fill: number; band: number };
}

/**
 * The four roles a room wears, from one colour; the neutral ink when there is none, or it is not one (grey, near
 * black or near white), so every role still holds its contrast and no room wears a colour nobody chose for it.
 */
export function deriveAccent(hex: string | null | undefined): Accent {
  const valid = typeof hex === "string" && /^#[0-9a-fA-F]{6}$/.test(hex);
  const [L, C] = valid ? toOklch(hex) : [0, 0];
  const base = (valid && C >= 0.06 && L > 0.2 && L < 0.97 ? hex : NEUTRAL_ACCENT).toLowerCase();
  const accent = gate(base, PAPER, 3.0);
  const ink = gate(base, PAPER, 4.5);
  const fill = gate(base, WHITE, 4.5);
  const w = contrast(WHITE, accent);
  const k = contrast(DEN_INK, accent);
  return {
    source: base,
    accent,
    ink,
    fill,
    bandText: w >= k ? "light" : "dark",
    contrast: { accent: +contrast(accent, PAPER).toFixed(2), ink: +contrast(ink, PAPER).toFixed(2), fill: +contrast(fill, WHITE).toFixed(2), band: +Math.max(w, k).toFixed(2) },
  };
}

/**
 * The colours a page designed for a room is given (lib/ask/room-front.ts): the accent's roles and, cut from the same
 * hue, a soft ground for a band or a panel and a hairline, so the page is plainly in the brand's colour and every
 * text role still holds its contrast. With no brand colour set anywhere it is the chassis' neutrals (ink, the warm
 * ground, its border), read from the brand's tokens: a quiet page, never a product's colour and never bare black.
 */
export function designColours(given: Accent | null): { set: boolean; accent: string; ink: string; fill: string; tint: string; line: string; muted: string } {
  const muted = gate(core.v9.gaugeLine.toLowerCase(), PAPER, 4.5);
  if (!given) {
    const plain = deriveAccent(null);
    return { set: false, accent: plain.accent, ink: plain.ink, fill: plain.fill, tint: den.groundLight.toLowerCase(), line: den.borderLight.toLowerCase(), muted };
  }
  const [, C, H] = toOklch(given.source);
  return { set: true, accent: given.accent, ink: given.ink, fill: given.fill, tint: fromOklch(0.97, Math.min(C, 0.025), H), line: fromOklch(0.9, Math.min(C, 0.04), H), muted };
}

/** What a source gives a room: an accent, a logo, or both; null when it has nothing set. */
export interface LookGiven {
  accent: string | null;
  logo: { type: LogoType; sha256: string } | null;
  /**
   * A logo kept elsewhere, by its address: only the one Foxden Admin's workspace profile gave for the company
   * (./look-sources/company.ts), and only where the source holds no logo of its own. Never typed, never stored.
   */
  logoUrl?: string | null;
  /** The name the logo stands for, as its alt text. */
  name: string | null;
}

export interface RoomLook {
  source: LookSource;
  /** Null: the neutral ink (`deriveAccent(null)`). */
  accent: Accent | null;
  logo: { type: LogoType; sha256: string } | null;
  /** The company's logo at the address Admin's workspace profile gave, when the source has none of its own; else null. */
  logoUrl: string | null;
  name: string | null;
  /** True when the chosen source had nothing set, so the room wears the plain look. */
  unset: boolean;
}

export interface LookRoom {
  id: string;
  organisationId: string;
  lookSource: LookSource;
  fennecDealId: string | null;
}

export interface LookSourceModule {
  /** What this source gives the room, or null for nothing set (or not connected). */
  read(db: DbOrTx, room: LookRoom): Promise<LookGiven | null>;
  /** The logo's bytes, when this source gave one. */
  logo(db: DbOrTx, room: LookRoom): Promise<{ bytes: Buffer; type: LogoType; sha256: string } | null>;
}

export const LOOK_SOURCES: Record<Exclude<LookSource, "none">, LookSourceModule> = { manual: manualLook, org: orgLook, fennec: fennecLook };

/** What a room wears now, from its source, decided at every view (a brand changed reaches every room following it). */
export async function lookOf(db: DbOrTx, room: LookRoom): Promise<RoomLook> {
  if (room.lookSource === "none") return { source: "none", accent: null, logo: null, logoUrl: null, name: null, unset: false };
  const given = await LOOK_SOURCES[room.lookSource].read(db, room);
  const logo = given?.logo ?? null;
  // A logo of the source's own always wins over one kept elsewhere.
  const logoUrl = logo ? null : (given?.logoUrl ?? null);
  return { source: room.lookSource, accent: given?.accent ? deriveAccent(given.accent) : null, logo, logoUrl, name: given?.name ?? null, unset: !given || (!given.accent && !logo && !logoUrl) };
}

/** The logo's bytes from the room's source, or null. */
export async function lookLogo(db: DbOrTx, room: LookRoom): Promise<{ bytes: Buffer; type: LogoType; sha256: string } | null> {
  return room.lookSource === "none" ? null : LOOK_SOURCES[room.lookSource].logo(db, room);
}

/**
 * The accent as CSS custom properties for a room's own pages (CSS Modules read them). A room with no accent
 * of its own wears the neutral ink, cut by the same gate, so a visitor never sees a product's colour.
 */
export function accentStyle(given: Accent | null): Record<string, string> {
  const accent = given ?? deriveAccent(null);
  return {
    "--room-accent": accent.accent,
    "--room-accent-ink": accent.ink,
    "--room-accent-fill": accent.fill,
    "--room-band-text": accent.bandText === "light" ? WHITE : DEN_INK,
  };
}

export const LOOK_SOURCE_WORDS: Record<LookSource, string> = {
  none: "Plain: no colour and no logo",
  manual: "Set on this room",
  org: "The organisation's brand",
  fennec: "The deal's company, from Fennec",
};

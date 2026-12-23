// GENERATED — do not edit by hand.
// Run `bun scripts/gen-fox.ts` from tools/foxden to regenerate.
// Sources: packages/brand/assets/codefox/fox-source.png at the standard
// (34x32, ink bias 0.14) and micro (10x10) sizes, plus the species coats in
// packages/brand/tokens/products.json: PRD Appendix C, §9.2 and §9.3.

import type { Role } from "./grid.ts";

const CODE_TO_ROLE: Readonly<Record<string, Role | null>> = {
  ".": null,
  a: "accent",
  s: "shadow",
  h: "highlight",
  e: "ear",
  r: "ruff",
  u: "ruffsh",
  i: "ink",
  f: "ink_flipped",
  k: "ink_stroke",
};

function decode(rows: readonly string[]): (Role | null)[][] {
  return rows.map((row) => Array.from(row, (ch) => CODE_TO_ROLE[ch] ?? null));
}

// Unflipped: correct as-is on light terminals.
const LIGHT_ROWS = [
  "...a..........................a...",
  "...eaa.......................ae...",
  "...eeaa....................aaee...",
  "...eeaaaa................aaaaee...",
  "...eeeaaaaa............aaaaaeee...",
  "...eeeeaaaaaa........aaaaaaeeee...",
  "...eeeeaaaaaaaaaaaaaaaaaaaaeeee...",
  "...seeeeaaaahaaaaaaaahaaaaeeees...",
  "...ssseeeaahhaaaaaaaahhaaeeesss...",
  "...ssssseahhhaaaaaaaahhhaesssss...",
  "....sssssahhhaaaaaaahhhhasssss....",
  "....ssssaahhhhaaaaaahhhhaassss....",
  "....sssaaaahhhaaaaaahhhaaaasss....",
  "....ssaaaaaahhaaaaaahhaaaaaass....",
  "....saaaaaaahhaaaaaahhaaaaaaas....",
  "....aaaaaaaaahaaaaaahaaaaaaaaa....",
  "....aaaaaaiiiiaaaaaaiiiiaaaaaa....",
  "...aaaaasiiiiiaaaaaaiiiissaaaaa...",
  "..aaaassssiiiiaaaaaaiiiissssaaaa..",
  ".aaassssssssssaaaaaassssssssssaaa.",
  ".assssssssssssaaaaaassssssssssssa.",
  ".uuuuuuuuuusssaaaaaasssuuuuuuuuuu.",
  "..uuuuuuuuusssaaaaaasssuuuuuuuuu..",
  "....uuuuuuurssaaaaaassruuuuuuu....",
  ".......uuuurrsaaaaaasrruuuuu......",
  "........uuuursaaaaassruuuu........",
  "...........urrsaaaasrruu..........",
  ".............rsaaaasr.............",
  "...............iiii...............",
  "...............iiii...............",
  "...............iiii...............",
  "..................................",
] as const;

// Exposed-ink stroke applied: the black nose keeps its colour and is
// ringed in ruff so it reads on dark terminals.
const DARK_ROWS = [
  "...a..........................a...",
  "...eaa.......................ae...",
  "...eeaa....................aaee...",
  "...eeaaaa................aaaaee...",
  "...eeeaaaaa............aaaaaeee...",
  "...eeeeaaaaaa........aaaaaaeeee...",
  "...eeeeaaaaaaaaaaaaaaaaaaaaeeee...",
  "...seeeeaaaahaaaaaaaahaaaaeeees...",
  "...ssseeeaahhaaaaaaaahhaaeeesss...",
  "...ssssseahhhaaaaaaaahhhaesssss...",
  "....sssssahhhaaaaaaahhhhasssss....",
  "....ssssaahhhhaaaaaahhhhaassss....",
  "....sssaaaahhhaaaaaahhhaaaasss....",
  "....ssaaaaaahhaaaaaahhaaaaaass....",
  "....saaaaaaahhaaaaaahhaaaaaaas....",
  "....aaaaaaaaahaaaaaahaaaaaaaaa....",
  "....aaaaaaiiiiaaaaaaiiiiaaaaaa....",
  "...aaaaasiiiiiaaaaaaiiiissaaaaa...",
  "..aaaassssiiiiaaaaaaiiiissssaaaa..",
  ".aaassssssssssaaaaaassssssssssaaa.",
  ".assssssssssssaaaaaassssssssssssa.",
  ".uuuuuuuuuusssaaaaaasssuuuuuuuuuu.",
  "..uuuuuuuuusssaaaaaasssuuuuuuuuu..",
  "....uuuuuuurssaaaaaassruuuuuuu....",
  ".......uuuurrsaaaaaasrruuuuu......",
  "........uuuursaaaaassruuuu........",
  "...........urrsaaaasrruu..........",
  ".............rsaaaasr.............",
  "..............kiiiik..............",
  "..............kiiiik..............",
  "..............kiiiik..............",
  "..............kkkkkk..............",
] as const;

// micro (10x5 cells): §9.2's list-bullet size, at the legibility floor.
const MICRO_LIGHT_ROWS = [
  ".a......a.",
  ".eaa..aae.",
  ".sahaahas.",
  ".sahaahas.",
  ".aaiaaiaa.",
  ".ssiaaiss.",
  ".uusaasuu.",
  "...raar...",
  "....ii....",
  "..........",
] as const;

const MICRO_DARK_ROWS = [
  ".a......a.",
  ".eaa..aae.",
  ".sahaahas.",
  ".sahaahas.",
  ".aaiaaiaa.",
  ".ssiaaiss.",
  ".uusaasuu.",
  "...raar...",
  "...kiik...",
  "...kkkk...",
] as const;

export const FOX_STANDARD_LIGHT: readonly (Role | null)[][] = decode(LIGHT_ROWS);
export const FOX_STANDARD_DARK: readonly (Role | null)[][] = decode(DARK_ROWS);
export const FOX_MICRO_LIGHT: readonly (Role | null)[][] = decode(MICRO_LIGHT_ROWS);
export const FOX_MICRO_DARK: readonly (Role | null)[][] = decode(MICRO_DARK_ROWS);

/** One product's brand identity, as the tokens define it. `accent: null` is
 * the machine family, which carries no species and inherits the Codefox coat. */
export interface Species {
  id: string;
  displayName: string;
  family: string;
  species: string | null;
  descriptor: string | null;
  accent: { light: string; dark: string } | null;
}

export const SPECIES: readonly Species[] = [
  { id: "codefox", displayName: "Codefox", family: "machine", species: "red fox", descriptor: null, accent: null },
  { id: "pulse", displayName: "Pulse", family: "machine", species: null, descriptor: null, accent: null },
  { id: "probe", displayName: "Probe", family: "machine", species: null, descriptor: null, accent: null },
  { id: "protocol", displayName: "Protocol", family: "machine", species: null, descriptor: null, accent: null },
  { id: "admin", displayName: "Admin", family: "machine", species: null, descriptor: null, accent: null },
  { id: "fennec", displayName: "Fennec", family: "den", species: "fennec fox", descriptor: "CRM", accent: { light: "#524CE3", dark: "#96A2FC" } },
  { id: "recall", displayName: "Arctic", family: "den", species: "arctic fox", descriptor: "Meet", accent: { light: "#3E7A99", dark: "#7FB9D8" } },
  { id: "corsac", displayName: "Corsac", family: "den", species: "corsac fox", descriptor: "Sign", accent: { light: "#948C82", dark: "#A39A8F" } },
  { id: "pampas", displayName: "Pampas", family: "den", species: "pampas fox", descriptor: "Forms", accent: { light: "#A4604E", dark: "#DA9580" } },
  { id: "library", displayName: "Vulpes", family: "den", species: null, descriptor: "Library", accent: { light: "#2F7A6C", dark: "#7CC2B2" } },
  { id: "growth", displayName: "Swift", family: "den", species: "swift fox", descriptor: "Growth", accent: { light: "#067555", dark: "#8AE4BF" } },
];

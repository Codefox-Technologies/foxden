#!/usr/bin/env bun
/**
 * Build step for the fox mark (T14). Ports quantize -> downsample-by-mode
 * (ink bias) -> exposed-ink flood-fill flip from
 * the original render script, at the standard size ONLY
 * (PRD Appendix C, §13 Phase 1 scope): no other sizes, no coat recolour,
 * no state tints.
 *
 * Decodes packages/brand/assets/codefox/fox-source.png (1218x1160, 8-bit
 * RGBA, non-interlaced) with a minimal inline PNG decoder: zlib inflate via
 * node:zlib plus scanline unfiltering, rather than adding a native
 * dependency for one known-shape file.
 *
 * Run from tools/foxden: `bun scripts/gen-fox.ts`.
 * Output: src/fox/fox.data.ts (GENERATED, committed, see its header).
 *
 * `bun scripts/gen-fox.ts --check` renders the same module and DIFFS it
 * against the committed file without writing anything. That is what the gate
 * in scripts/check.sh uses: the old gate regenerated into the working tree
 * and then ran `git diff --exit-code`, so an unrelated dirty fox.data.ts
 * failed the run for a drift it had itself just caused, and a clean run left
 * the tree modified (audit 07, 7.4).
 */
import { inflateSync } from "node:zlib";
import { MANIFEST_IDS, UNTIL_LAUNCH } from "../src/manifest/load.ts";
import {
  downsampleByMode,
  strokeExposedInk,
  quantize,
  type Grid,
  type PaletteRole,
  type Role,
} from "../src/fox/grid.ts";

const SOURCE_PATH = new URL(
  "../../../packages/brand/assets/codefox/fox-source.png",
  import.meta.url,
);
const OUTPUT_PATH = new URL("../src/fox/fox.data.ts", import.meta.url);

const STANDARD_WIDTH = 34;
const STANDARD_HEIGHT = 32;
const STANDARD_INK_BIAS = 0.14;

// micro: PRD §9.2's 10x5 cell size, "narrow terminals, list bullets". Ten
// columns is the stated legibility floor: below it the eyes merge into a bar.
const MICRO_WIDTH = 10;
const MICRO_HEIGHT = 10;

const TOKENS_PATH = new URL(
  "../../../packages/brand/tokens/products.json",
  import.meta.url,
);

interface DecodedPng {
  width: number;
  height: number;
  pixels: Uint8Array; // RGBA, row-major, 4 bytes/pixel
}

function readUint32(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset]! << 24) | (buf[offset + 1]! << 16) | (buf[offset + 2]! << 8) | buf[offset + 3]!) >>>
    0
  );
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function decodePng(buf: Uint8Array): DecodedPng {
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== PNG_SIGNATURE[i]) throw new Error("not a PNG file");
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatParts: Uint8Array[] = [];

  while (offset < buf.length) {
    const length = readUint32(buf, offset);
    const type = String.fromCharCode(buf[offset + 4]!, buf[offset + 5]!, buf[offset + 6]!, buf[offset + 7]!);
    const dataStart = offset + 8;
    const data = buf.subarray(dataStart, dataStart + length);
    if (type === "IHDR") {
      width = readUint32(data, 0);
      height = readUint32(data, 4);
      bitDepth = data[8]!;
      colorType = data[9]!;
      interlace = data[12]!;
    } else if (type === "IDAT") {
      idatParts.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset = dataStart + length + 4; // skip the checksum
  }

  if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
    throw new Error(
      `unsupported PNG: bitDepth=${bitDepth} colorType=${colorType} interlace=${interlace} ` +
        "(this decoder only handles 8-bit RGBA, non-interlaced)",
    );
  }

  let idatLength = 0;
  for (const part of idatParts) idatLength += part.length;
  const idat = new Uint8Array(idatLength);
  let idatPos = 0;
  for (const part of idatParts) {
    idat.set(part, idatPos);
    idatPos += part.length;
  }
  const raw = inflateSync(idat);

  const bytesPerPixel = 4;
  const rowBytes = width * bytesPerPixel;
  const pixels = new Uint8Array(width * height * bytesPerPixel);
  let prevRow = new Uint8Array(rowBytes);
  let rawOffset = 0;

  for (let y = 0; y < height; y++) {
    const filterType = raw[rawOffset]!;
    rawOffset += 1;
    const currRow = new Uint8Array(rowBytes);
    for (let i = 0; i < rowBytes; i++) {
      const rawByte = raw[rawOffset + i]!;
      const a = i >= bytesPerPixel ? currRow[i - bytesPerPixel]! : 0;
      const b = prevRow[i]!;
      const c = i >= bytesPerPixel ? prevRow[i - bytesPerPixel]! : 0;
      let value: number;
      switch (filterType) {
        case 0:
          value = rawByte;
          break;
        case 1:
          value = rawByte + a;
          break;
        case 2:
          value = rawByte + b;
          break;
        case 3:
          value = rawByte + Math.floor((a + b) / 2);
          break;
        case 4:
          value = rawByte + paeth(a, b, c);
          break;
        default:
          throw new Error(`unsupported PNG filter type ${filterType}`);
      }
      currRow[i] = value & 0xff;
    }
    pixels.set(currRow, y * rowBytes);
    rawOffset += rowBytes;
    prevRow = currRow;
  }

  return { width, height, pixels };
}

function quantizeImage(png: DecodedPng): (PaletteRole | null)[][] {
  const roles: (PaletteRole | null)[][] = [];
  for (let y = 0; y < png.height; y++) {
    const row: (PaletteRole | null)[] = [];
    const rowOffset = y * png.width * 4;
    for (let x = 0; x < png.width; x++) {
      const i = rowOffset + x * 4;
      row.push(quantize(png.pixels[i]!, png.pixels[i + 1]!, png.pixels[i + 2]!, png.pixels[i + 3]!));
    }
    roles.push(row);
  }
  return roles;
}

const CODE_BY_ROLE: Readonly<Record<Role, string>> = {
  accent: "a",
  shadow: "s",
  highlight: "h",
  ear: "e",
  ruff: "r",
  ruffsh: "u",
  ink: "i",
  ink_flipped: "f",
  ink_stroke: "k",
};

function encodeGrid(grid: Grid): string[] {
  return grid.map((row) => row.map((cell) => (cell === null ? "." : CODE_BY_ROLE[cell])).join(""));
}

function quoteRows(rows: readonly string[]): string {
  return rows.map((row) => `  "${row}",`).join("\n");
}

interface ProductToken {
  /** A species whose product has not graduated to the shared registry. */
  dormant?: boolean;
  id: string;
  displayName: string;
  family: string;
  species: string | null;
  descriptor?: string;
  accent: { light: string; dark: string; ink: string } | null;
}

/** The species coats, straight from the brand package (§9.3). Baked in rather
 * than read at runtime because the shipped binary has no repo beside it: and
 * because check.sh's determinism step then fails the moment the tokens change
 * without this file being regenerated. */
function renderSpecies(tokens: ProductToken[]): string {
  const rows = tokens.map((t) => {
    const accent = t.accent
      ? `{ light: "${t.accent.light}", dark: "${t.accent.dark}" }`
      : "null";
    const species = t.species === null ? "null" : `"${t.species}"`;
    const descriptor = t.descriptor === undefined ? "null" : `"${t.descriptor}"`;
    const mark = UNTIL_LAUNCH.includes(t.id) ? ` // until launch: ${t.id}` : "";
    return `  { id: "${t.id}", displayName: "${t.displayName}", family: "${t.family}", species: ${species}, descriptor: ${descriptor}, accent: ${accent} },${mark}`;
  });
  return rows.join("\n");
}

function renderModule(light: Grid, dark: Grid, microLight: Grid, microDark: Grid, tokens: ProductToken[]): string {
  return `// GENERATED — do not edit by hand.
// Run \`bun scripts/gen-fox.ts\` from tools/foxden to regenerate.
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
${quoteRows(encodeGrid(light))}
] as const;

// Exposed-ink stroke applied: the black nose keeps its colour and is
// ringed in ruff so it reads on dark terminals.
const DARK_ROWS = [
${quoteRows(encodeGrid(dark))}
] as const;

// micro (10x5 cells): §9.2's list-bullet size, at the legibility floor.
const MICRO_LIGHT_ROWS = [
${quoteRows(encodeGrid(microLight))}
] as const;

const MICRO_DARK_ROWS = [
${quoteRows(encodeGrid(microDark))}
] as const;

export const FOX_STANDARD_LIGHT: readonly (Role | null)[][] = decode(LIGHT_ROWS);
export const FOX_STANDARD_DARK: readonly (Role | null)[][] = decode(DARK_ROWS);
export const FOX_MICRO_LIGHT: readonly (Role | null)[][] = decode(MICRO_LIGHT_ROWS);
export const FOX_MICRO_DARK: readonly (Role | null)[][] = decode(MICRO_DARK_ROWS);

/** One product's brand identity, as the tokens define it. \`accent: null\` is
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
${renderSpecies(tokens)}
];
`;
}

async function main(): Promise<void> {
  const check = Bun.argv.includes("--check");
  const bytes = new Uint8Array(await Bun.file(SOURCE_PATH).arrayBuffer());
  const png = decodePng(bytes);
  const roles = quantizeImage(png);
  // Downsample one row short and append a transparent bottom margin, so the
  // nose never sits on the canvas edge: the exposed-ink stroke needs a row
  // beneath it to close the muzzle from below. Grid stays STANDARD_HEIGHT.
  const body = downsampleByMode(roles, STANDARD_WIDTH, STANDARD_HEIGHT - 1, STANDARD_INK_BIAS);
  const light: Grid = [...body, new Array<Role | null>(STANDARD_WIDTH).fill(null)];
  const dark = strokeExposedInk(light);

  // Micro gets the same one-row-short treatment: the stroke needs a row under
  // the muzzle to close it from below.
  const microBody = downsampleByMode(roles, MICRO_WIDTH, MICRO_HEIGHT - 1, STANDARD_INK_BIAS);
  const microLight: Grid = [...microBody, new Array<Role | null>(MICRO_WIDTH).fill(null)];
  const microDark = strokeExposedInk(microLight);

  // Dormant rows stay out of the fox, as they stay out of the shared registry
  // (packages/brand/scripts/sync-registry.mjs filters `!p.dormant`).
  // Private products have art only in builds that carry their manifests.
  const tokens = ((await Bun.file(TOKENS_PATH).json()) as ProductToken[]).filter((t) =>
    UNTIL_LAUNCH.includes(t.id) ? MANIFEST_IDS.includes(t.id) : !t.dormant,
  );
  const rendered = renderModule(light, dark, microLight, microDark, tokens);

  if (check) {
    const committed = await Bun.file(OUTPUT_PATH).text();
    if (committed === rendered) {
      console.log("gen-fox: src/fox/fox.data.ts matches fox-source.png");
      return;
    }
    console.error(
      "gen-fox: src/fox/fox.data.ts has drifted from fox-source.png —\n" +
        "  run `bun scripts/gen-fox.ts` and commit the regenerated file.",
    );
    process.exit(1);
  }

  await Bun.write(OUTPUT_PATH, rendered);
}

await main();

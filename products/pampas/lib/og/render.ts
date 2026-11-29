import { readFile } from "node:fs/promises";
import { join } from "node:path";
// Turbopack's strict ESM resolution: opentype.js's .mjs build has named exports only.
import { parse as parseOpentype, type Font } from "opentype.js";
import sharp from "sharp";
import { resolveTheme, type Theme } from "@codefoxai/pampas-core";

const WIDTH = 1200;
const HEIGHT = 630;
const TITLE_SIZE = 68;
const TITLE_WIDTH = 960;
const TITLE_LIMIT = 80;
const FALLBACK = {
  accent: "#A4604E",
  background: "#FAF8F5",
  text: "#221F1A",
} as const;

let fontPromise: Promise<Font> | undefined;

function loadSora(): Promise<Font> {
  // The promise is the module-level cache: every render in this process shares
  // one font read and parse, including concurrent publishes.
  return (fontPromise ??= readFile(join(process.cwd(), "app/fonts/Sora.ttf")).then((bytes) => {
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    // Sora is variable; opentype.js uses its default instance, which is all the
    // deterministic publish renderer needs.
    return parseOpentype(buffer);
  }));
}

function resolvedColor(value: string | undefined, fallback: string): string {
  return value && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
}

function width(font: Font, value: string): number {
  return font.getAdvanceWidth(value, TITLE_SIZE);
}

function splitAtWidth(font: Font, value: string): [line: string, rest: string] {
  if (width(font, value) <= TITLE_WIDTH) return [value, ""];

  const characters = Array.from(value);
  let lastFit = 1;
  for (let index = 2; index <= characters.length; index += 1) {
    if (width(font, characters.slice(0, index).join("")) > TITLE_WIDTH) break;
    lastFit = index;
  }

  const fitted = characters.slice(0, lastFit).join("");
  const wordBreak = fitted.lastIndexOf(" ");
  const split = wordBreak > 0 ? wordBreak : lastFit;
  return [
    characters.slice(0, split).join("").trim(),
    characters.slice(split).join("").trim(),
  ];
}

function ellipsise(font: Font, value: string): string {
  const ellipsis = "…";
  let characters = Array.from(value.replace(/…+$/, "").trim());
  while (characters.length > 0 && width(font, `${characters.join("")}${ellipsis}`) > TITLE_WIDTH) {
    characters = characters.slice(0, -1);
  }
  return `${characters.join("").trimEnd()}${ellipsis}`;
}

function titleLines(font: Font, rawTitle: string): string[] {
  const normalized = rawTitle.replace(/\s+/g, " ").trim();
  if (!normalized) return [];

  const characters = Array.from(normalized);
  const limited = characters.length > TITLE_LIMIT
    ? `${characters.slice(0, TITLE_LIMIT - 1).join("").trimEnd()}…`
    : normalized;
  const [first, rest] = splitAtWidth(font, limited);
  if (!rest) return [first];

  const [second, overflow] = splitAtWidth(font, rest);
  return [first, overflow ? ellipsise(font, second) : second];
}

function glyphPath(font: Font, value: string, x: number, baseline: number, size: number): string {
  // getPath already emits SVG-space coordinates; opentype.js 2 otherwise
  // applies a second Y-axis flip while serialising the path data.
  return font.getPath(value, x, baseline, size).toPathData({ decimalPlaces: 2, flipY: false });
}

function composeSvg(font: Font, title: string, theme: Theme, brand: string | undefined): string {
  const resolved = resolveTheme(theme);
  const background = resolvedColor(resolved.background, FALLBACK.background);
  const accent = resolvedColor(resolved.accent, FALLBACK.accent);
  const text = resolvedColor(resolved.text, FALLBACK.text);
  const lines = titleLines(font, title);
  const lockupX = lines.length ? 104 : 358;
  const lockupBaseline = lines.length ? 536 : 335;
  // A form's card is the form's: its title, and under it the brand the caller names (the organisation),
  // never ours. Only the generic card (no title) carries the Pampas Forms lockup.
  const lockupText = lines.length ? brand?.replace(/\s+/g, " ").trim().slice(0, 40) : "Pampas Forms";
  const lockup = lockupText ? glyphPath(font, lockupText, lockupX, lockupBaseline, 42) : null;
  const titlePaths = lines.map((line, index) =>
    `<path d="${glyphPath(font, line, 104, 238 + index * 92, TITLE_SIZE)}" fill="${text}"/>`
  ).join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}"><rect width="${WIDTH}" height="${HEIGHT}" fill="${background}"/><rect width="28" height="${HEIGHT}" fill="${accent}"/><rect x="76" y="78" width="84" height="10" rx="5" fill="${accent}"/>${titlePaths}${lockup ? `<path d="${lockup}" fill="${lines.length ? accent : text}"/>` : ""}</svg>`;
}

export async function renderOgImage(opts: { title: string; theme: Theme; brand?: string }): Promise<Buffer> {
  const font = await loadSora();
  const svg = composeSvg(font, opts.title, opts.theme, opts.brand);
  return sharp(Buffer.from(svg))
    .png({ compressionLevel: 9, adaptiveFiltering: false })
    .toBuffer();
}

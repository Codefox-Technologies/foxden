/** The single call-site API for the fox mark: resolve capabilities and a theme
 * once, then ask for a block of text. Everything else in `fox/` is plumbing. */

import type { Capabilities } from "../term/capabilities.ts";
import { visibleWidth } from "../term/render.ts";
import { emitFox, type Theme } from "./emit.ts";
import { recoatPalette } from "./grid.ts";
import {
  FOX_MICRO_DARK,
  FOX_MICRO_LIGHT,
  FOX_STANDARD_DARK,
  FOX_STANDARD_LIGHT,
} from "./fox.data.ts";

/** A species coat's palette, or `{}` so an accent-less mark renders unchanged. */
function coat(accentHex: string | null): { palette?: ReturnType<typeof recoatPalette> } {
  return accentHex ? { palette: recoatPalette(accentHex) } : {};
}

/** The standard fox as ANSI text, "" when it should not render (`caps.fox`
 * encodes every §9.8 condition; colour-off is belt-and-braces). */
export function foxBlock(caps: Capabilities, theme: Theme, accentHex: string | null = null): string {
  if (!caps.fox) return "";
  if (caps.color === "none") return "";

  const grid = theme === "dark" ? FOX_STANDARD_DARK : FOX_STANDARD_LIGHT;
  return emitFox(grid, { color: caps.color, theme, ...coat(accentHex) });
}

/** The micro mark (10 × 5) in a product's coat (§9.2 size, §9.3 species; null
 * = Codefox). Ten columns is the PRD's legibility floor: no smaller size
 * exists, so callers drop the art instead. */
export function foxMicroBlock(caps: Capabilities, theme: Theme, accentHex: string | null): string {
  if (!caps.fox) return "";
  if (caps.color === "none") return "";

  const grid = theme === "dark" ? FOX_MICRO_DARK : FOX_MICRO_LIGHT;
  return emitFox(grid, { color: caps.color, theme, palette: recoatPalette(accentHex) });
}

/** The micro mark with a few words to its right, at its eyes and not at the tips of its ears; the words alone where
 * no fox is drawn. */
export function foxBeside(fox: string, said: readonly string[]): string[] {
  const art = fox.split("\n").filter((line) => line.trim() !== "");
  if (art.length === 0) return said.map((line) => `  ${line}`);
  const width = Math.max(...art.map(visibleWidth));
  const top = Math.max(0, Math.floor((art.length - said.length) / 2));
  return Array.from({ length: Math.max(art.length, said.length) }, (_, i) => {
    const left = art[i] ?? "";
    return `  ${left}${" ".repeat(width - visibleWidth(left))}   ${said[i - top] ?? ""}`.trimEnd();
  });
}

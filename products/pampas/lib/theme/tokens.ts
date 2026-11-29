/**
 * The palette this app actually renders, read out of the suite chassis.
 *
 * This file used to be a second copy of it — eleven hex values per scheme,
 * hand-kept in step with globals.css by a test that checked the two strings
 * matched. The palette now comes from @codefox/brand (core tokens, the Pampas
 * accent overlay, the den chassis and its ink canvas), so the copy would be a
 * third source of truth. It resolves the real files instead, which is what
 * lets lib/theme/contrast.test.ts keep measuring the pairs that ship.
 *
 * Node-only (it reads files): tests and scripts, never a bundled module.
 */
import { readFileSync } from "node:fs";

const brand = (f: string) => new URL(`../../packages/brand/${f}`, import.meta.url);

/** `--name: value` pairs, comments stripped. `within` narrows to one block. */
function declarations(css: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[a-z0-9-]+)\s*:\s*([^;}]+)/gi))
    out.set(m[1], m[2].trim());
  return out;
}

const expand = (hex: string) =>
  hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`.toLowerCase() : hex.toLowerCase();

/** `color-mix(in srgb, A p%, B)` — the chassis' one composite recipe (tints). */
function mix(a: string, pct: number, b: string): string {
  const ch = (h: string, i: number) => parseInt(h.slice(1 + i * 2, 3 + i * 2), 16);
  const p = pct / 100;
  return (
    "#" +
    [0, 1, 2]
      .map((i) => Math.round(ch(a, i) * p + ch(b, i) * (1 - p)).toString(16).padStart(2, "0"))
      .join("")
  );
}

function resolver(decls: Map<string, string>) {
  const seen = new Set<string>();
  const value = (name: string): string | null => {
    if (seen.has(name)) return null;
    seen.add(name);
    const v = decls.get(name);
    seen.delete(name);
    return v ? literal(v) : null;
  };
  const literal = (v: string): string | null => {
    if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) return expand(v);
    const ref = /^var\(\s*(--[a-z0-9-]+)\s*\)$/i.exec(v);
    if (ref) return value(ref[1]);
    const m = /^color-mix\(\s*in srgb\s*,\s*(.+?)\s+(\d+)%\s*,\s*(.+?)\s*\)$/i.exec(v);
    if (!m) return null;
    const [a, b] = [literal(m[1]), literal(m[3])];
    return a && b ? mix(a, Number(m[2]), b) : null;
  };
  return value;
}

/** The role names this app's Tailwind aliases are built from. */
const ROLES = {
  bg: "--fx-ground",
  card: "--fx-surface",
  fg: "--fx-ink",
  muted: "--fx-muted",
  border: "--fx-line",
  accent: "--fx-accent",
  accentFill: "--fx-accent-fill",
  accentFg: "--fx-accent-fill-ink",
  accentSoft: "--fx-accent-soft",
  danger: "--fx-danger",
  dangerFill: "--fx-danger-fill",
  dangerFg: "--fx-danger-fill-ink",
  ring: "--fx-focus",
} as const;

function scheme(mode: "light" | "v9"): Record<keyof typeof ROLES, string> {
  const files = ["dist/core.css", "dist/product-pampas.css", "css/den.css"];
  let css = files.map((f) => readFileSync(brand(f), "utf8")).join("\n");
  if (mode === "v9") {
    // What the app draws (app/layout.tsx always sets data-den="v9"):
    // the v9 tokens, then den-v9.css' role block, the first rule in the file.
    // Only that block, because later ones turn the roles for the dark rail and
    // a flat map would measure the page with whichever came last.
    css += "\n" + ["dist/v9/core.css", "dist/v9/product-pampas.css"].map((f) => readFileSync(brand(f), "utf8")).join("\n");
    const src = readFileSync(brand("css/den-v9.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const start = src.indexOf(':root[data-den="v9"],');
    css += "\n" + src.slice(src.indexOf("{", start) + 1, src.indexOf("\n}", start));
  }
  const value = resolver(declarations(css));
  const out = {} as Record<keyof typeof ROLES, string>;
  for (const [role, token] of Object.entries(ROLES) as Array<[keyof typeof ROLES, string]>) {
    const hex = value(token);
    if (!hex) throw new Error(`chassis token ${token} does not resolve to a colour`);
    out[role] = hex;
  }
  return out;
}

export const TOKENS = { light: scheme("light"), v9: scheme("v9") } as const;

// Pairs the contrast test enforces (text, ground, min ratio):
export const CONTRAST_PAIRS: Array<[
  keyof typeof TOKENS.light,
  keyof typeof TOKENS.light,
  number,
]> = [
  ["fg", "bg", 4.5], ["fg", "card", 4.5], ["muted", "bg", 4.5], ["muted", "card", 4.5],
  ["muted", "border", 4.5],
  // White text sits on the FILLS, which are theme-invariant; the theme-aware
  // --accent and --danger are text and indicator colours and are measured as
  // such (3:1 for an indicator, 4.5:1 where they carry words).
  ["accentFg", "accentFill", 4.5], ["dangerFg", "dangerFill", 4.5],
  ["danger", "bg", 4.5], ["danger", "card", 4.5],
  ["accent", "bg", 3.0], ["ring", "bg", 3.0],
];

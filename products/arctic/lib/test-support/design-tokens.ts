/**
 * Reads the real app/globals.css and hands back its custom properties.
 *
 * Deliberately parses the stylesheet rather than holding a copy of the values —
 * a hardcoded copy keeps passing after someone edits the stylesheet, which is
 * exactly the failure mode the contrast tests exist to catch.
 *
 * Test-only (node fs). Not matched by the vitest `*.test.ts` include, so it is
 * imported, never collected.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const GLOBALS_CSS = readFileSync(
  fileURLToPath(new URL("../../app/globals.css", import.meta.url)),
  "utf8",
);

/** Canon v9's light theme: `<html data-den="v9">`, set only while Arctic draws light. */
export const V9 = ':root[data-den="v9"]';
/** The v9 rail and phone drawer, the species' deep, where the sidebar's lists sit. */
export const V9_RAIL = ':root:is([data-den="v9"], [data-den-rail="v9"]) :is(.fx-rail, .fx-drawer)';

export const THEMES = [
  { label: "light", selector: ":root" },
  { label: "dark", selector: ".dark" },
  { label: "v9 light", selector: V9 },
] as const;

/**
 * The rail is not one of THEMES because not everything is drawn on it. The
 * indicators are,
 * so the focus and selection tests measure it as well.
 */
export const RAIL_THEMES = [{ label: "v9 rail", selector: V9_RAIL }] as const;

/**
 * What each block falls back to, in the cascade's order. A v9 block re-points
 * only some tokens, and the rest resolve from the block it sits on, exactly as
 * they do in the browser.
 */
const CASCADE: Record<string, string[]> = {
  [V9]: [":root"],
  [V9_RAIL]: [V9, ":root"],
};

/** Every surface a ring, border or piece of text can be drawn on top of. */
export const SURFACE_TOKENS = [
  "background",
  "surface",
  "surface-2",
  "elevated",
  "accent-soft",
] as const;

/**
 * Slice out a top-level rule body by selector, e.g. `:root` or `.dark`. A v9
 * block comes back followed by the blocks it falls back to (CASCADE), so the
 * first declaration of a token is the one the browser would use.
 */
export function ruleBody(selector: string): string {
  return [ownBody(selector), ...(CASCADE[selector] ?? []).map(ownBody)].join("\n");
}

function ownBody(selector: string): string {
  const start = GLOBALS_CSS.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`${selector} block not found in globals.css`);
  const end = GLOBALS_CSS.indexOf("\n}", start);
  if (end < start) throw new Error(`${selector} block is unterminated`);
  return GLOBALS_CSS.slice(start, end);
}

/** Read one `--name: #rrggbb;` declaration out of a rule body. */
export function customProperty(body: string, name: string): string {
  const match = body.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`));
  if (!match) throw new Error(`--${name} not found (or not a 6-digit hex)`);
  return match[1];
}

/** The surfaces of one theme, as `{ "--surface-2": "#f0ede8", ... }`. */
export function surfaces(selector: string): Record<string, string> {
  const body = ruleBody(selector);
  return Object.fromEntries(
    SURFACE_TOKENS.map((name) => [`--${name}`, customProperty(body, name)]),
  );
}

/* ------------------------------------------------------------------ *
 * Source scanning, for the call-site lints.
 *
 * Shared so focus-ring.test.ts and selected-indicator.test.ts cannot drift
 * into scanning different sets of files — a lint that quietly stops covering
 * a directory reads exactly like a lint that passes.
 * ------------------------------------------------------------------ */

const APP_ROOT = fileURLToPath(new URL("../..", import.meta.url));

function walk(dir: string, ext: readonly string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(APP_ROOT, dir), { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const rel = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(rel, ext));
    else if (ext.some((e) => rel.endsWith(e))) out.push(rel);
  }
  return out;
}

export interface Source {
  path: string;
  text: string;
}

const read = (paths: string[]): Source[] =>
  paths.map((path) => ({ path, text: readFileSync(join(APP_ROOT, path), "utf8") }));

/**
 * Every `.tsx` under components/ and app/ — the files that actually apply
 * classes to elements. The right scope for "is this call site written
 * correctly".
 */
export const TSX_SOURCES: Source[] = read([...walk("components", [".tsx"]), ...walk("app", [".tsx"])]);

/**
 * Everything Tailwind scans for class names, which is wider: it reads `.ts`
 * too, and a class name mentioned in a *comment* there is extracted and
 * emitted into the bundle exactly as if it had been applied. The right scope
 * for "can this class exist at all".
 */
export const TAILWIND_SOURCES: Source[] = read(
  ["components", "app", "lib"].flatMap((dir) => walk(dir, [".ts", ".tsx"])),
);

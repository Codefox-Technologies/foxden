import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CONTRAST_FLOOR, contrastRatio } from "@/lib/embed/accent";

/**
 * The contrast and visibility gate — `docs/foundation-status.md`'s "complete
 * explicit contrast and visibility gates", enforced here rather than promised.
 *
 * Culpeo writes no literal hex: every colour in its nine CSS files is a
 * `var(--fx-*)` from the chassis `app/layout.tsx` imports. That makes the
 * first test below the important one. CUL-14 (#1437) shipped
 * `var(--fx-warning)` — a token that has never existed in the chassis — and
 * CSS did what CSS does with an unknown custom property: fell silently back
 * to the declaration's fallback, a hardcoded amber nobody could read. No
 * ratio check would have caught it, because there was no pair to measure.
 * A person reading a screenshot caught it. This catches the next one.
 *
 * The WCAG maths is `lib/embed/accent.ts`, which the embed accent already
 * uses — the same definition the product ships, not a second copy of it.
 *
 * What this gate does NOT see (it is a lint over source, not a renderer):
 *  - values that do not resolve to a hex. `color-mix()`, `rgba()`, gradients,
 *    named colours and `transparent` drop out, so a pair expressed that way
 *    is ungated.
 *  - halves that live in different blocks — a `:hover` overriding only the
 *    background over an inherited colour, or any pairing that exists only
 *    once the DOM nests two classes.
 *  - the large-text allowance. 4.5:1 is applied to every pair, including
 *    headings WCAG would let sit at 3:1 — stricter, never looser.
 */

/**
 * The chassis, in `app/layout.tsx`'s import order: later definitions win, as in
 * the browser.
 *
 * **Read out of the layout, not listed here.** This was a hand-kept list that
 * said it mirrored the layout, and it stopped: Culpeo opted
 * in to den canon v9 — four more stylesheets, including the one that re-points
 * every `--fx-*` role at the species — and the list did not know. The gate went
 * on measuring the palette the product used to wear, which is worse than not
 * measuring at all, because it reports a ratio for a colour pair nothing draws.
 *
 * A list that has to be kept in step with a file, beside that file, is a seam;
 * reading the file is one line longer and cannot drift.
 */
const CHASSIS = chassisFromLayout();

function chassisFromLayout(): string[] {
  const layout = readFileSync(
    path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), "app/layout.tsx"),
    "utf8",
  );
  // Only the brand's own sheets: the product's are globbed by ownStyleSheets().
  const files = [...layout.matchAll(/^import\s+"\.\.\/(packages\/brand\/[^"]+\.css)"/gm)].map((m) => m[1]);
  expect(files.length, "no brand stylesheets found in app/layout.tsx — the import shape changed").toBeGreaterThan(4);
  expect(files, "the v9 chassis is imported but the roles file is missing").toContain("packages/brand/css/den-v9.css");
  return files;
}

/**
 * Custom properties no stylesheet defines because something at runtime does.
 * Each names where, and the test below fails if that file stops setting it —
 * an allowlist that cannot outlive its reason.
 */
const RUNTIME_TOKENS = [
  { token: "--font-sora", setIn: "app/layout.tsx", why: "next/font variable" },
  { token: "--font-source", setIn: "app/layout.tsx", why: "next/font variable" },
  { token: "--font-mono", setIn: "app/layout.tsx", why: "next/font variable" },
  { token: "--culpeo-list-w", setIn: "components/ConversationList.tsx", why: "the list splitter's width" },
];

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Culpeo's own stylesheets. Globbed, so a new one is gated the day it lands. */
function ownStyleSheets(): string[] {
  const files = [
    ...globSync("app/**/*.css", { cwd: ROOT }),
    ...globSync("components/**/*.css", { cwd: ROOT }),
  ].sort();
  expect(files.length, "no CSS found — the glob is stale").toBeGreaterThan(0);
  return files;
}

function expand(hex: string): string {
  const h = hex.toLowerCase();
  return h.length === 4 ? `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}` : h;
}

/** Every `--x: y` declared across the chassis and Culpeo's own sheets. */
function declarations(): Map<string, string> {
  const raw = new Map<string, string>();
  for (const f of [...CHASSIS, ...ownStyleSheets()]) {
    for (const m of read(f).matchAll(/(--[a-z0-9_-]+)\s*:\s*([^;}]+)/gi)) raw.set(m[1], m[2].trim());
  }
  return raw;
}

const DECLARED = declarations();

/** A token flattened to hex, following `var()` chains; null for anything else. */
function hexToken(name: string, seen = new Set<string>()): string | null {
  if (seen.has(name)) return null;
  seen.add(name);
  const v = DECLARED.get(name);
  if (!v) return null;
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) return expand(v);
  const ref = /^var\(\s*(--[a-z0-9_-]+)\s*\)$/i.exec(v);
  return ref ? hexToken(ref[1], seen) : null;
}

type Block = { selector: string; body: string };

/** Innermost rule blocks — a block containing `{` is a wrapper, e.g. `@media` or `@layer`. */
function ruleBlocks(css: string): Block[] {
  const out: Block[] = [];
  const opens: number[] = [];
  for (let i = 0; i < css.length; i++) {
    if (css[i] === "{") {
      opens.push(i);
    } else if (css[i] === "}") {
      const open = opens.pop();
      if (open === undefined) throw new Error("unbalanced `}` in CSS");
      const body = css.slice(open + 1, i);
      if (!body.includes("{")) {
        const prev = Math.max(css.lastIndexOf("{", open - 1), css.lastIndexOf("}", open - 1));
        out.push({ selector: css.slice(prev + 1, open).trim().replace(/\s+/g, " "), body });
      }
    }
  }
  if (opens.length > 0) throw new Error("unbalanced `{` in CSS");
  return out;
}

/**
 * The last value declared for any of `props` in this block, as hex.
 * A value that resolves to neither hex nor a hex token still counts as the
 * winning declaration — it shadows anything above it, and the pair drops out.
 */
function hexValue(body: string, props: string[]): string | null {
  let found: string | null = null;
  for (const decl of body.split(";")) {
    const m = /^\s*([a-z-]+)\s*:\s*(.+?)\s*$/i.exec(decl);
    if (!m || !props.includes(m[1].toLowerCase())) continue;
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(m[2]);
    const ref = /^var\(\s*(--[a-z0-9_-]+)\s*\)/i.exec(m[2]);
    found = hex ? expand(hex[0]) : ref ? hexToken(ref[1]) : null;
  }
  return found;
}

describe("contrast and visibility", () => {
  it("every custom property a stylesheet reads is one something defines", () => {
    const runtime = new Set(RUNTIME_TOKENS.map((t) => t.token));
    const unknown: string[] = [];
    for (const file of ownStyleSheets()) {
      for (const m of read(file).matchAll(/var\(\s*(--[a-z0-9_-]+)/gi)) {
        if (!DECLARED.has(m[1]) && !runtime.has(m[1])) unknown.push(`${file}: var(${m[1]})`);
      }
    }
    // This is the CUL-14 fault: a token that reads fine and renders as its
    // fallback. Name the file and the token, because "contrast failed" would
    // send the next reader looking for a ratio that was never computed.
    expect([...new Set(unknown)]).toEqual([]);
  });

  it("every runtime token is still set by the file that claims to set it", () => {
    for (const { token, setIn } of RUNTIME_TOKENS) {
      expect(read(setIn), `${setIn} no longer sets ${token} — drop it from RUNTIME_TOKENS`).toContain(
        token,
      );
    }
  });

  it("every text/ground pair in the UI clears the floor", () => {
    const files = [...ownStyleSheets(), "packages/brand/css/ui.css", "packages/brand/css/shell.css"];
    const pairs: Array<{ where: string; ratio: number; note: string }> = [];
    for (const file of files) {
      for (const { selector, body } of ruleBlocks(read(file))) {
        const fg = hexValue(body, ["color"]);
        const bg = hexValue(body, ["background", "background-color"]);
        if (!fg || !bg) continue;
        const ratio = contrastRatio(fg, bg);
        pairs.push({ where: `${file} { ${selector} }`, ratio, note: `${fg} on ${bg}` });
      }
    }
    // Every colour in the shared layers is a var, so these pairs exist only
    // while token resolution works. If this drops to zero the gate has gone
    // quiet on the controls and the shell without a rule changing.
    expect(pairs.length, "no colour pairs parsed — did token resolution break?").toBeGreaterThan(20);
    expect(
      pairs.filter((p) => p.where.startsWith("packages/brand/css/")).length,
      "the shared control and shell layers contributed no pairs",
    ).toBeGreaterThan(0);

    expect(
      pairs
        .filter((p) => p.ratio < CONTRAST_FLOOR)
        .map((p) => `${p.where}: ${p.note} — ${p.ratio.toFixed(2)}:1`),
    ).toEqual([]);
  });

  it("the keyboard focus ring is visible on both grounds", () => {
    // One recipe rings the whole app (`app/globals.css`, in @layer components
    // so it beats every control's own outline). It is the pair a keyboard user
    // most needs, and the gate above cannot see it: an outline is not a
    // background.
    const globals = read("app/globals.css");
    const rule = /:focus-visible[^{]*\{([^}]*)\}/i.exec(globals);
    expect(rule, "no :focus-visible rule in app/globals.css").toBeTruthy();
    // `outline: <width> solid <colour>` — the colour is the var after the
    // style keyword, not the first var in the declaration (that is the width).
    const colour = /outline:\s*[^;]*?\bsolid\s+var\(\s*(--[a-z0-9_-]+)\s*\)/i.exec(rule![1]);
    expect(colour, "the focus outline's colour slot is not a custom property").toBeTruthy();

    const ring = hexToken(colour![1]);
    expect(ring, `the focus ring colour var(${colour![1]}) does not resolve to a hex`).toBeTruthy();

    // It rings at an offset, so it sits on whatever the control sits on: the
    // page ground or a surface.
    for (const token of ["--fx-ground", "--fx-surface"]) {
      const ground = hexToken(token);
      expect(ground, `${token} does not resolve`).toBeTruthy();
      const ratio = contrastRatio(ring!, ground!);
      expect(ratio, `ring ${ring} on ${token} ${ground} — ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        CONTRAST_FLOOR,
      );
    }
  });
});

describe("an accent typed without its #", () => {
  it("gains the # it was missing, and nothing else changes", async () => {
    const { typedAccent } = await import("@/lib/embed/accent");
    expect(typedAccent(" 0a7d4f ")).toBe("#0a7d4f");
    expect(typedAccent("#8F6295")).toBe("#8F6295");
    expect(typedAccent("0a7d4")).toBe("0a7d4");
    expect(typedAccent("")).toBe("");
  });
});

import { describe, it, expect } from "vitest";
import { contrastRatio, NON_TEXT_CONTRAST_FLOOR } from "./wcag";
import {
  GLOBALS_CSS,
  SURFACE_TOKENS,
  RAIL_THEMES,
  THEMES,
  TSX_SOURCES,
  customProperty,
  ruleBody,
  surfaces,
} from "./test-support/design-tokens";

/* ------------------------------------------------------------------ *
 * The focus indicator.
 *
 * A focus ring is the only thing telling a keyboard user where they are, and
 * it is the one piece of the design system nobody looks at while building —
 * you see it by tabbing, not by clicking. It went unnoticed at the retired
 * ring token faded to 40% (1.47:1) across nineteen call sites for exactly
 * that reason. (Named in prose rather than spelled: Tailwind scans this file.
 * That token no longer resolves, so spelling it emits nothing today — but the
 * habit is what emitted a live faded-accent rule from a comment elsewhere.)
 *
 * Two independent things are pinned here, because either one alone lets the
 * bug back in:
 *   1. the token clears WCAG 1.4.11's 3:1 floor on every surface it can land on
 *   2. no call site re-fades it with an opacity modifier
 * ------------------------------------------------------------------ */

describe.each([...THEMES, ...RAIL_THEMES])("--focus-ring: $label theme", ({ selector }) => {
  const focusRing = customProperty(ruleBody(selector), "focus-ring");
  const themeSurfaces = surfaces(selector);

  it("is defined as a 6-digit hex", () => {
    expect(focusRing).toMatch(/^#[0-9a-f]{6}$/i);
  });

  // The gate. A ring is non-text UI, so 3:1 against what it sits on — and it
  // sits on whichever surface the focused element happens to be drawn over,
  // which is why every surface is checked rather than just --background.
  it.each(SURFACE_TOKENS.map((name) => [`--${name}`]))(
    `clears the ${NON_TEXT_CONTRAST_FLOOR}:1 non-text floor on %s`,
    (surfaceName) => {
      const surface = themeSurfaces[surfaceName];
      const ratio = contrastRatio(focusRing, surface);
      expect(
        ratio,
        `--focus-ring (${focusRing}) on ${surfaceName} (${surface}) is ${ratio.toFixed(2)}:1`,
      ).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST_FLOOR);
    },
  );

  it("is reachable from Tailwind, so `ring-focus-ring` actually generates", () => {
    // Without this @theme mapping the class silently produces no ring at all —
    // strictly worse than the faint one it replaced.
    expect(GLOBALS_CSS).toContain("--color-focus-ring: var(--focus-ring);");
  });
});

describe("--ring — the retired token", () => {
  it("is gone, so a stale `ring-ring` cannot resolve to nothing", () => {
    expect(ruleBody(":root")).not.toMatch(/--ring:/);
    expect(ruleBody(".dark")).not.toMatch(/--ring:/);
    expect(GLOBALS_CSS).not.toContain("--color-ring:");
  });
});

/* ------------------------------------------------------------------ *
 * Call-site rules.
 * ------------------------------------------------------------------ */

// Scanning lives in test-support so selected-indicator.test.ts lints the same
// file set. Note the division of labour: this file owns the rings drawn under
// a focus variant; selected-indicator.test.ts owns every ring regardless of
// variant, which is what catches a faded accent ring carrying no variant at
// all. (Described, not spelled — see the assembly note below.)
const SOURCES = TSX_SOURCES;

/** `focus-visible:ring-<token>`, `focus:ring-<token>`, `focus-within:ring-<token>`. */
const FOCUS_RING_CLASS = /focus(?:-visible|-within)?:ring-([A-Za-z0-9/[\].,_%-]+)/g;

/** Ring utilities that carry no colour, and so are always fine under focus. */
function isNonColourRingUtility(token: string): boolean {
  return (
    /^(?:0|1|2|4|8)$/.test(token) || // width
    /^\[[^\]]+\]$/.test(token) || // arbitrary width, e.g. ring-[3px]
    token === "inset" ||
    token.startsWith("offset-")
  );
}

describe("focus ring call sites", () => {
  it("finds the focus rings — guards against the scan silently matching nothing", () => {
    const total = SOURCES.reduce(
      (n, { text }) => n + [...text.matchAll(FOCUS_RING_CLASS)].length,
      0,
    );
    expect(total).toBeGreaterThan(30);
  });

  it.each(SOURCES.filter(({ text }) => text.includes(":ring-")).map((s) => [s.path, s]))(
    "%s draws every focus ring in the solid --focus-ring token",
    (_path, source) => {
      const offenders = [...(source as { text: string }).text.matchAll(FOCUS_RING_CLASS)]
        .map((m) => m[1])
        .filter((token) => token !== "focus-ring" && !isNonColourRingUtility(token));
      // An opacity modifier lands here too — it is part of the captured token,
      // and a faded ring is the whole defect this file exists for.
      // Class names are assembled rather than written out because Tailwind
      // scans this file, and a literal would generate a dead utility.
      expect(
        offenders,
        `focus rings must use the solid focus token; found ${offenders.map((t) => `ring-${t}`).join(", ")}`,
      ).toEqual([]);
    },
  );

  it.each(SOURCES.filter(({ text }) => /focus(?:-visible|-within)?:ring-/.test(text)).map((s) => [s.path, s]))(
    "%s pairs every focus ring width with a colour",
    (_path, source) => {
      const { text } = source as { text: string };
      // A width with no colour falls back to currentColor, which tracks the
      // element's text colour and lands wherever that happens to be.
      const widths = [...text.matchAll(/focus(?:-visible|-within)?:ring-(?:0|1|2|4|8|\[)/g)].length;
      const colours = [...text.matchAll(/focus(?:-visible|-within)?:ring-focus-ring\b/g)].length;
      expect(colours, `${widths} focus ring width(s) but ${colours} colour(s)`).toBe(widths);
    },
  );

  it("has no `ring-ring` left anywhere — the class no longer resolves", () => {
    const stale = SOURCES.filter(({ text }) => /\bring-ring\b/.test(text)).map((s) => s.path);
    expect(stale).toEqual([]);
  });
});

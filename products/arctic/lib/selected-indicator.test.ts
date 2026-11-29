import { describe, it, expect } from "vitest";
import { compositeOver, contrastRatio, NON_TEXT_CONTRAST_FLOOR } from "./wcag";
import {
  GLOBALS_CSS,
  SURFACE_TOKENS,
  TAILWIND_SOURCES,
  RAIL_THEMES,
  THEMES,
  TSX_SOURCES,
  customProperty,
  ruleBody,
  surfaces,
} from "./test-support/design-tokens";

/* ------------------------------------------------------------------ *
 * The selection indicator.
 *
 * Sibling of focus-ring.test.ts, and the same defect one channel over. Focus
 * had been drawn in a faded ring; selection had been drawn in a faded ring
 * *and* a fill too pale to mean anything — `bg-accent-soft` is 1.13:1 on
 * --background, so with the ring discounted "which day is selected" was
 * conveyed at roughly nothing.
 *
 * Selection is harder than focus in one specific way, and it is the reason
 * this is a bar rather than a nicer-coloured ring: Tailwind's ring utilities
 * all write a single box-shadow slot. A selected chip that is also focused
 * cannot show two rings — the focus variant wins and the selection ring is
 * simply gone. Selection therefore owns a channel focus does not touch.
 *
 * Three things are pinned, because each one alone lets the bug back in:
 *   1. --selected clears 3:1 on every surface it can be drawn against
 *   2. it is reachable from Tailwind, so the utility is not silently dead
 *   3. no ring anywhere — under a focus variant or not — is re-faded with an
 *      opacity modifier, and no ring is drawn in an unsanctioned colour
 * ------------------------------------------------------------------ */

describe.each([...THEMES, ...RAIL_THEMES])("--selected: $label theme", ({ selector }) => {
  const body = ruleBody(selector);
  const selected = customProperty(body, "selected");
  const themeSurfaces = surfaces(selector);

  it("is defined as a 6-digit hex", () => {
    expect(selected).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it.each(SURFACE_TOKENS.map((name) => [`--${name}`]))(
    `clears the ${NON_TEXT_CONTRAST_FLOOR}:1 non-text floor on %s`,
    (surfaceName) => {
      const surface = themeSurfaces[surfaceName];
      const ratio = contrastRatio(selected, surface);
      expect(
        ratio,
        `--selected (${selected}) on ${surfaceName} (${surface}) is ${ratio.toFixed(2)}:1`,
      ).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST_FLOOR);
    },
  );

  /*
   * The week view draws meeting blocks on translucent tints (KIND_BLOCK in
   * CalendarView: --accent, --success and --muted-foreground at 10%, 15% when
   * hovered) rather than on a named surface, and the selection bar sits on top
   * of those. They are not in SURFACE_TOKENS because nothing else lands on
   * them, but they are exactly the case a ring-offset could not have covered:
   * an offset fixes the ring's inner edge only, and the tint is the outer one.
   */
  const TINTS: [string, number][] = [
    ["accent", 0.1],
    ["accent", 0.15],
    ["success", 0.1],
    ["success", 0.15],
    ["muted-foreground", 0.1],
    ["muted-foreground", 0.15],
  ];

  it.each(TINTS)("clears the floor on the week-view %s/%d block tint", (token, alpha) => {
    const tint = compositeOver(
      customProperty(body, token),
      alpha,
      themeSurfaces["--background"],
    );
    const ratio = contrastRatio(selected, tint);
    expect(
      ratio,
      `--selected (${selected}) on ${token} at ${alpha} (${tint}) is ${ratio.toFixed(2)}:1`,
    ).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST_FLOOR);
  });

  it("is not the focus colour — the two states co-occur on one element", () => {
    // A selected chip can also be the focused chip. They are separated first by
    // channel (bar vs ring, enforced by the call-site lint below) and second by
    // colour; this pins the second so a later "tidy-up" cannot collapse them
    // into one token and undo the first by making the distinction invisible.
    expect(selected).not.toBe(customProperty(body, "focus-ring"));
  });

  it("is reachable from Tailwind, so the selected bar actually generates", () => {
    // Without this mapping the utility resolves to no colour and the bar is a
    // 3px transparent strip — the pale-fill bug again, but harder to spot.
    expect(GLOBALS_CSS).toContain("--color-selected: var(--selected);");
  });
});

/* ------------------------------------------------------------------ *
 * Call-site rules.
 *
 * focus-ring.test.ts lints rings written under a focus variant. That is what
 * let the faded accent ring through: it carried no variant, so nothing looked
 * at it. These rules look at every ring regardless of variant.
 *
 * Complete utility names are assembled rather than written out, and offenders
 * are described in prose — Tailwind scans this file, so a literal would
 * generate the very class being banned. That is not hypothetical: the first
 * draft of this file named the offender in a comment, and the build duly
 * emitted a `--tw-ring-color: var(--accent)` rule for it. Which is also why
 * the faded-ring rule below scans .ts as well as .tsx: Tailwind's source set
 * is wider than the set of files that apply classes, so a lint scoped to call
 * sites is scoped more narrowly than the damage.
 * ------------------------------------------------------------------ */

const ring = (token: string) => `ring-${token}`;

/** Ring colours the design system sanctions, and nothing else. */
const SANCTIONED_RING_COLOURS = ["focus-ring", "selected"];

/** Any ring utility carrying an opacity modifier, variant or not. */
const FADED_RING = /\b(ring-(?:offset-)?[A-Za-z0-9-]+\/\d+)/g;

/**
 * Any ring COLOUR utility: `ring-<token>`, with or without a variant. The
 * leading `[A-Za-z]` is what excludes widths — `ring-2` and `ring-[3px]` both
 * fail it — so this never sees a utility that sets no colour except the two
 * named ones, which isNonColourRingUtility drops.
 */
const RING_COLOUR = /\bring-([A-Za-z][A-Za-z0-9-]*)\b/g;

/** Ring utilities that set something other than a colour. */
function isNonColourRingUtility(token: string): boolean {
  return token === "inset" || token.startsWith("offset");
}

describe("ring call sites, every variant", () => {
  it("finds the rings — guards against the scan silently matching nothing", () => {
    const total = TSX_SOURCES.reduce(
      (n, { text }) => n + [...text.matchAll(RING_COLOUR)].length,
      0,
    );
    expect(total).toBeGreaterThan(30);
  });

  it("no ring anywhere is faded with an opacity modifier", () => {
    // The composite of a translucent ring against its surface is what gets
    // painted, and it is always closer to the surface than the token is —
    // lib/wcag.ts `compositeOver` is the arithmetic. This is the rule the
    // focus-only lint could not express.
    //
    // Scanned over TAILWIND_SOURCES, not just call sites: the class only has
    // to appear somewhere Tailwind reads to end up in the bundle.
    const offenders = TAILWIND_SOURCES.flatMap(({ path, text }) =>
      [...text.matchAll(FADED_RING)].map((m) => `${path}: ${m[1]}`),
    );
    expect(offenders, `faded rings found: ${offenders.join(", ")}`).toEqual([]);
  });

  it("every ring is drawn in a sanctioned token", () => {
    // --accent is not on the list on purpose: it is 2.79:1 on --surface-2 and
    // 2.71:1 on --accent-soft, so a ring drawn in it fails the moment it lands
    // on a raised surface. That is what --focus-ring and --selected exist for.
    const offenders = TSX_SOURCES.flatMap(({ path, text }) =>
      [...text.matchAll(RING_COLOUR)]
        .map((m) => m[1])
        .filter(
          (token) => !isNonColourRingUtility(token) && !SANCTIONED_RING_COLOURS.includes(token),
        )
        .map((token) => `${path}: ${ring(token)}`),
    );
    expect(
      offenders,
      `rings must use ${SANCTIONED_RING_COLOURS.map(ring).join(" or ")}; found ${offenders.join(", ")}`,
    ).toEqual([]);
  });
});

/**
 * Corsac brand tokens for email — documented copies of
 * `packages/brand/tokens/core.json` and `packages/brand/tokens/products.json`
 * (@codefox/brand, the single source of truth), kept in lockstep until this
 * surface consumes the tokens directly. Pattern precedent: Arctic's
 * `products/arctic/lib/brand.ts`, which is the first of the pattern.
 *
 * Why copies exist at all: the transactional emails (templates.ts) must
 * inline plain hex — email clients strip stylesheets — so they cannot read
 * the app's CSS. This file carries only what the emails use.
 *
 * Never add a colour here that does not exist as a token in the brand
 * package — the one documented exception is `action.fill` below, which
 * mirrors the app's measured deep-stone button fill.
 */
export const BRAND = {
  /**
   * Product identity — tokens/products.json, id "corsac". displayName
   * "Corsac" + descriptor "Sign": unlike Arctic, this product speaks as the
   * full lockup in user-facing email copy (userInviteEmail's subject already
   * says "on Corsac Sign"), so the eyebrow carries both words.
   */
  product: {
    name: "Corsac Sign",
    family: "den", // products.json[corsac].family — species accent on the shared den chassis
  },

  /**
   * core.json families.machine — parent-brand values. On Corsac surfaces the
   * parent orange appears ONLY as the byline's "Codefox" (law 01). It is never
   * an accent here: corsac's accent is stone.
   */
  machine: {
    ink: "#050505", // --brand-machine-ink — the email's outer wrapper ground
  },

  /** core.json families.den — the shared den paper chassis. */
  den: {
    surfaceLight: "#FFFFFF", // --brand-den-surface-light — the card
    inkLight: "#221F1A", // --brand-den-ink-light — card text
  },

  /** products.json[corsac].accent — the corsac-fox stone accents. */
  accent: {
    light: "#948C82", // accent.light — fills/rules only; FAILS under white text (3.3:1) — never a button
    dark: "#A39A8F", // accent.dark — stone as text on dark/ink grounds (7.35:1 on the wrapper)
    ink: "#777068", // accent.ink — stone-coloured TEXT/links on light grounds (4.88:1 on the card — the 4.5:1 text gate)
  },

  /**
   * The app's primary-action fill — NOT a brand-package token. Corsac's
   * accent.light fails white text (3.3:1, under the 4.5:1 gate — measured in
   * components/ceremony/ceremony.module.css), so every corsac surface fills
   * buttons with this deepened stone instead: white on #6F675D is 5.56:1.
   * Keep in lockstep with the app's module CSS until the brand package grows
   * an action token.
   */
  action: {
    fill: "#6F675D",
  },

  /**
   * The locked inline-byline device — "by Codefox" (brand.md attribution
   * canon). "Codefox" is Sora 600 in the parent orange — the ONE baselined
   * exception to the orange-text gate (accepted in the brand package's
   * tests/design.test.mjs). Never restyle it into the stone accent.
   */
  byline: {
    text: "by Codefox",
    codefox: "#E9843A", // = machine.accent — styleguide `.byline b{color:var(--brand-machine-accent)}`
    byDark: "#9C9186", // "by" on dark/ink grounds (6.61:1 on the wrapper) — styleguide `.anchor-foot .byline`
  },
} as const;

// Emails can't load webfonts reliably, so each stack names the brand face for
// clients that have it and falls back to the system register it echoes:
// Sora → system sans 600 (display), Source Sans 3 → system sans (body),
// Fragment Mono → system mono caps (micro-labels). Same stacks as Arctic's
// lib/email.ts — the faces are fleet-wide (core.json `type`).
export const FONT_STACK =
  "'Source Sans 3',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Oxygen,Ubuntu,'Helvetica Neue',Arial,sans-serif";
export const FONT_DISPLAY =
  "'Sora',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif";
export const FONT_MONO = "'Fragment Mono',ui-monospace,Menlo,Consolas,monospace";

/** Blend two token hexes (0..1 toward `to`) — derived greys stay traceable. */
export function mixHex(from: string, to: string, amount: number): string {
  const f = from.match(/\w\w/g)!.map((c) => parseInt(c, 16));
  const t = to.match(/\w\w/g)!.map((c) => parseInt(c, 16));
  return `#${f
    .map((c, i) =>
      Math.round(c + (t[i] - c) * amount)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

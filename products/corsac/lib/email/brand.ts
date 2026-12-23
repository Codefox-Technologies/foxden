/**
 * Copies of `packages/brand/tokens/core.json` and `products.json`, because email clients strip stylesheets and
 * mail must inline plain hex. Keep them in step, and never add a colour that is not a token there, except
 * `action.fill` below.
 */
export const BRAND = {
  /** Both words: this product speaks as the full lockup in mail. */
  product: {
    name: "Corsac Sign",
    family: "den",
  },

  /** The parent orange appears only as the byline's "Codefox", never as an accent. */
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
    light: "#948C82", // accent.light: fills and rules only. FAILS under white text (3.3:1), so never a button
    dark: "#A39A8F", // accent.dark — stone as text on dark/ink grounds (7.35:1 on the wrapper)
    ink: "#777068", // accent.ink — stone-coloured TEXT/links on light grounds (4.88:1 on the card — the 4.5:1 text gate)
  },

  /**
   * Not a brand token. accent.light fails white text (3.3:1), so buttons use this deeper stone (5.56:1). Keep in
   * step with components/ceremony/ceremony.module.css.
   */
  action: {
    fill: "#6F675D",
  },

  /**
   * "by Codefox": the parent orange is the one accepted exception to the orange-text gate. Never restyle it into
   * the stone accent.
   */
  byline: {
    text: "by Codefox",
    codefox: "#E9843A", // = machine.accent — styleguide `.byline b{color:var(--brand-machine-accent)}`
    byDark: "#9C9186", // "by" on dark/ink grounds (6.61:1 on the wrapper) — styleguide `.anchor-foot .byline`
  },
} as const;

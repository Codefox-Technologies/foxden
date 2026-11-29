/**
 * The colours a transactional email may wear, as literal hex: mail clients strip stylesheets and have no
 * `var()` or `color-mix()`, so a layout cannot read `packages/brand/dist/*.css`.
 *
 * Every value here is a documented copy of a token in `packages/brand/tokens/{core,products}.json` (or of
 * `css/den.css` where the chassis names a role no token does, the muted grey), and
 * `tests/email-shell.test.ts` fails the day a copy and its source disagree. Nothing here is invented; a
 * product that needs another colour passes it through `EmailBrand`, it does not add one here.
 *
 * Dependency-free (no Node import, no JSX) so Pulse's CommonJS build and a worker can take it.
 */

/** `core.json` families.machine: the parent look the ink-wrapper products (Admin, Pulse, Corsac, Arctic) wear. */
export const MACHINE = {
  ink: "#050505",
  foreground: "#FAFAFA",
  accent: "#E9843A",
  accentInk: "#A85410",
  line: "#27272A",
} as const;

/** `core.json` families.den (the light half) and `css/den.css` `--fx-muted`. */
export const DEN = {
  ground: "#FAF8F5",
  surface: "#FFFFFF",
  ink: "#221F1A",
  border: "#E6E1D8",
  muted: "#5E584F",
} as const;

/** `products.json` accents, by product id. `fill` is what a primary button is filled with under white text. */
export const PRODUCT_ACCENTS = {
  fennec: { light: "#524CE3", dark: "#96A2FC", ink: "#463ECC", fill: "#524CE3" },
  recall: { light: "#3E7A99", dark: "#7FB9D8", ink: "#2F5C73", fill: "#3E7A99" },
  corsac: { light: "#948C82", dark: "#A39A8F", ink: "#777068", fill: "#6F675D" },
  pampas: { light: "#A4604E", dark: "#DA9580", ink: "#814839", fill: "#A4604E" },
  communications: { light: "#8F6295", dark: "#D0ACD5", ink: "#704576", fill: "#8F6295" },
  cape: { light: "#748D53", dark: "#A6BE8A", ink: "#60783F", fill: "#647D43" },
  library: { light: "#2F7A6C", dark: "#7CC2B2", ink: "#245E53", fill: "#2F7A6C" },
} as const;

export type AccentProduct = keyof typeof PRODUCT_ACCENTS;

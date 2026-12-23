/**
 * Literal hex, because mail clients strip stylesheets and have no `var()`. Every value must match a token in
 * `packages/brand/tokens/{core,products}.json`, or `css/den.css` where no token exists. A product's own colour
 * goes through `EmailBrand`, never here. Dependency-free: a CommonJS build and a worker take it.
 */

/** `core.json` families.machine. */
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
  sechura: { light: "#7839A5", dark: "#CC95FA", ink: "#672F8F", fill: "#7839A5" },
  library: { light: "#2F7A6C", dark: "#7CC2B2", ink: "#245E53", fill: "#2F7A6C" },
  growth: { light: "#067555", dark: "#8AE4BF", ink: "#067555", fill: "#067555" },
} as const;

export type AccentProduct = keyof typeof PRODUCT_ACCENTS;

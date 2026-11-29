/**
 * Where a product's real logo mark is, by registry id (`packages/shared/src/apps/registry.ts`): the one lookup every
 * surface that draws "this product" uses, so the update banner and Settings > Updates resolve it the same way.
 *
 * Convention: a product serves its own mark from its own `public/brand/<file>.svg`, copied from `assets/den/` (the species
 * heads) or `assets/machine/` (Admin, Pulse), so the path is the same origin-relative one in every product. A product
 * with no mark of its own (Library, Cloud) has no entry: the caller draws the suite fox, never a letter or a generic icon.
 */

/** The registry ids that have a mark, and the file each serves. */
export const PRODUCT_MARKS = {
  recall: "arctic.svg",
  fennec: "fennec.svg",
  corsac: "corsac.svg",
  pampas: "pampas.svg",
  communications: "culpeo.svg",
  cape: "cape.svg",
  management: "admin.svg",
  pulse: "pulse.svg",
} as const satisfies Record<string, string>;

export type MarkedApp = keyof typeof PRODUCT_MARKS;

/** The origin-relative URL of a product's mark, or null when it has none (draw the fox). */
export function productMarkSrc(app: string | null | undefined): string | null {
  if (!app || !Object.prototype.hasOwnProperty.call(PRODUCT_MARKS, app)) return null;
  return `/brand/${PRODUCT_MARKS[app as MarkedApp]}`;
}

/**
 * What a product says about itself before anyone has opened it: the browser tab, the home-screen icon,
 * the web manifest and the card a pasted link unfurls into (Slack, LinkedIn, iMessage, WhatsApp, mail).
 * One description for the suite, so a product never hand-types its own Open Graph block, title template
 * or manifest again. `ShareCard.tsx` draws the card; this half is plain data and strings, so Node's
 * tests and every bundler read it the same way.
 *
 * Colours come from `tokens/`, never a literal: a product names its id and gets its accent.
 *
 * A product's root layout spreads `suiteMetadata(...)`. The card it describes is the product's generic
 * one, and a page inherits it: Next copies `openGraph` and `twitter` down unless a page sets its own, and
 * nothing fills `og:title` from a page's `<title>`. So a page that holds something private says nothing
 * extra and stays generic; only a page whose content is public on purpose calls `shareCard(...)` with
 * its own title (Library's open link shares do).
 */
import core from "../tokens/core.json" with { type: "json" };
import products from "../tokens/products.json" with { type: "json" };

/** 1200 x 627: the house size for LinkedIn feed and link-preview images (AGENTS.md), used for every card. */
export const SHARE_CARD_SIZE = { width: 1200, height: 627 } as const;

export const DEN_GROUND = core.families.den.groundLight;
export const DEN_INK = core.families.den.inkLight;
export const DEN_BORDER = core.families.den.borderLight;
/** The fleet's icon ground (`--brand-machine-tile`), dark enough that a mark reads on a light or a dark tab strip. */
export const ICON_TILE = core.families.machine.tile;

/** The two accent roles a card and a manifest wear: the fill under white, and the ink for text on paper. */
export interface Accent {
  fill: string;
  ink: string;
}

/**
 * A den product's accent from `tokens/products.json`: the shipped one (`--brand-accent*` in its
 * `product-<id>.css`), or the v9 canon's, which the v9 heads (`assets/den/v9/`) are painted in. A card
 * wears the canon its head comes from, so the mark and the colour beside it never disagree.
 */
export function accentOf(id: string, canon: "shipped" | "v9" = "shipped"): Accent {
  const product = products.find((p) => p.id === id);
  const accent = canon === "v9" ? product?.v9 && { fill: product.v9.fill, ink: product.v9.accentInk } : product?.accent;
  if (!accent) throw new Error(`No ${canon} accent for "${id}" in packages/brand/tokens/products.json`);
  return { fill: accent.fill, ink: accent.ink };
}

/**
 * The suite's tab icon: a mark centred on the fleet tile, the construction Admin's, Corsac's and Pampas'
 * `icon.svg` already use (512 box, 112 corner, 80 inset). `rounded: false` is for the home-screen icon,
 * which the phone rounds itself. `glyph` is SVG markup in the mark's own `viewBox`.
 */
export function tileSvg(mark: { viewBox: string; glyph: string }, { rounded = true } = {}): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">` +
    `<rect width="512" height="512"${rounded ? ' rx="112"' : ""} fill="${ICON_TILE}"/>` +
    `<svg x="80" y="80" width="352" height="352" viewBox="${mark.viewBox}">${mark.glyph}</svg>` +
    `</svg>`
  );
}

/** A mark as `tileSvg` takes it, from a whole SVG file's text (an `assets/den/**` head): its view box and contents. */
export function markOf(svg: string): { viewBox: string; glyph: string } {
  const open = /<svg\b[^>]*\bviewBox="([^"]+)"[^>]*>/.exec(svg);
  const close = svg.lastIndexOf("</svg>");
  if (!open || close < 0) throw new Error("A mark is one <svg> with a viewBox");
  return { viewBox: open[1]!, glyph: svg.slice(open.index + open[0].length, close).replace(/<!--[\s\S]*?-->/g, "") };
}

/** The mark alone, as its own SVG document (the link card draws it on paper, not on the tile). */
export const markSvg = (mark: { viewBox: string; glyph: string }) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${mark.viewBox}">${mark.glyph}</svg>`;

export const svgDataUri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

/** The files an icon route answers (`app/icons/[file]/route.ts`), and the pixel size of each PNG. */
export const ICON_FILES = {
  "icon.svg": null,
  "icon-192.png": 192,
  "icon-512.png": 512,
  "apple-touch-icon.png": 180,
  "maskable-512.png": 512,
} as const;
/** The phone and the installed app shape these themselves, so they get the square tile. */
export const SQUARE_ICONS: readonly IconFile[] = ["apple-touch-icon.png", "maskable-512.png"];
export type IconFile = keyof typeof ICON_FILES;
export const isIconFile = (name: string): name is IconFile => Object.hasOwn(ICON_FILES, name);

export interface ProductHead {
  /** The product's full name, as its tab says it: "Vulpes Library", "Corsac Sign". */
  name: string;
  description: string;
  /** The deployment's own origin, so every image and link in the card is absolute; a crawler resolves nothing. */
  origin?: string | null;
  /** `false` keeps every page out of search indexes (an internal tool). */
  indexed?: boolean;
  /** The product serves `app/icons/[file]` and `app/manifest.ts` from this module. */
  iconSet?: boolean;
}

/**
 * The card a link unfurls into: the product's name and description unless a page passes its own title.
 * Returned whole, because a page's `openGraph` replaces its parent's rather than merging into it.
 */
export function shareCard(head: Pick<ProductHead, "name" | "description">, page?: { title: string; url?: string }) {
  const title = page?.title ?? head.name;
  // Named, not left to the product's `app/opengraph-image.tsx` alone: a segment that sets `openGraph`
  // drops the file-based image of the segment above it.
  const images = [{ url: "/opengraph-image", ...SHARE_CARD_SIZE, alt: head.name }];
  return {
    openGraph: { type: "website" as const, siteName: head.name, title, description: head.description, images, ...(page?.url ? { url: page.url } : {}) },
    twitter: { card: "summary_large_image" as const, title, description: head.description, images },
  };
}

/**
 * The root layout's metadata: one title shape for the whole suite, "<page> · <product>" (pages carry the
 * page half only), the generic card, and the icon set when the product serves one.
 */
export function suiteMetadata(head: ProductHead) {
  return {
    ...(head.origin ? { metadataBase: new URL(head.origin) } : {}),
    title: { default: head.name, template: `%s · ${head.name}` },
    description: head.description,
    applicationName: head.name,
    ...shareCard(head),
    ...(head.indexed === false ? { robots: { index: false, follow: false } } : {}),
    ...(head.iconSet
      ? {
          icons: {
            icon: [
              { url: "/icons/icon.svg", type: "image/svg+xml" },
              { url: "/icons/icon-192.png", type: "image/png", sizes: "192x192" },
            ],
            apple: { url: "/icons/apple-touch-icon.png", sizes: "180x180" },
          },
          manifest: "/manifest.webmanifest",
        }
      : {}),
  };
}

/** `app/manifest.ts`: installable, named, in the product's accent, with the icon route's three files. */
export function suiteManifest(head: { id: string; canon?: "shipped" | "v9"; name: string; shortName: string; description: string }) {
  return {
    id: "/",
    name: head.name,
    short_name: head.shortName,
    description: head.description,
    start_url: "/",
    display: "standalone" as const,
    background_color: DEN_GROUND,
    theme_color: accentOf(head.id, head.canon).fill,
    icons: [
      { src: "/icons/icon.svg", type: "image/svg+xml", sizes: "any" },
      { src: "/icons/icon-192.png", type: "image/png", sizes: "192x192" },
      { src: "/icons/icon-512.png", type: "image/png", sizes: "512x512" },
      { src: "/icons/maskable-512.png", type: "image/png", sizes: "512x512", purpose: "maskable" as const },
    ],
  };
}

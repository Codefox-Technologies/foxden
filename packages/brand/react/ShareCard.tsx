import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactElement } from "react";
import { DEN_BORDER, DEN_GROUND, DEN_INK, SHARE_CARD_SIZE, accentOf, markOf, isIconFile, ICON_FILES, markSvg, SQUARE_ICONS, svgDataUri, tileSvg } from "./suite-head.ts";

/**
 * The card a product's links unfurl into (`app/opengraph-image.tsx`), drawn for `next/og`'s
 * `ImageResponse`, which lays out flexbox only: every box with more than one child says so. Den paper and
 * ink, the product's head, its accent as the rule, and the den's byline.
 *
 * The product passes `ImageResponse` in rather than this file importing `next/og`: a module reached
 * through the `packages/brand` symlink resolves its imports from its real path, where no `next` is
 * installed (AGENTS.md, "the suite look", traps).
 */
export function ShareCard({ id, canon, name, line, mark }: {
  /** The product's id in the suite registry; picks its accent for the rule and the line. */
  id: string;
  /** Which canon's accent and head the card wears; the shipped one unless the product has opted into v9. */
  canon?: "shipped" | "v9";
  /** The product's name, the card's headline. */
  name: string;
  /** One line under the name: what the product is for. */
  line: string;
  /** The product's head, as `denHead()` reads it. */
  mark: { viewBox: string; glyph: string };
}) {
  const accent = accentOf(id, canon);
  return (
    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: 88, background: DEN_GROUND, color: DEN_INK, borderBottom: `14px solid ${accent.fill}` }}>
      <img src={svgDataUri(markSvg(mark))} width={150} height={150} alt="" />
      <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ fontSize: 84, fontWeight: 700, letterSpacing: -2 }}>{name}</div>
        <div style={{ marginTop: 20, fontSize: 36, color: accent.ink, maxWidth: 960 }}>{line}</div>
        <div style={{ marginTop: 40, paddingTop: 24, borderTop: `2px solid ${DEN_BORDER}`, fontSize: 26, opacity: 0.7 }}>by Codefox</div>
      </div>
    </div>
  );
}

/**
 * A den head as the card and the icon route draw it, read once at build from `assets/den/` (the shipped
 * heads) or `assets/den/v9/` (the v9 canon's, the only one Vulpes has), through the product's own
 * `packages/brand` symlink. The same file a product's UI imports, so the mark has one source.
 */
export function denHead(fox: string, canon: "shipped" | "v9" = "shipped") {
  return markOf(readFileSync(join(process.cwd(), "packages/brand/assets/den", canon === "v9" ? "v9" : "", `${fox}.svg`), "utf8"));
}

type ImageResponseLike = new (element: ReactElement, init: { width: number; height: number }) => Response;

/** `app/opengraph-image.tsx`'s default export, whole. */
export function shareCardImage(ImageResponse: ImageResponseLike, card: Parameters<typeof ShareCard>[0]): Response {
  return new ImageResponse(<ShareCard {...card} />, SHARE_CARD_SIZE);
}

/**
 * `app/icons/[file]/route.ts`'s answer: the tile as SVG, or drawn to PNG at the size the file names.
 * A name it does not serve is a 404, never a guess.
 */
export function iconResponse(ImageResponse: ImageResponseLike, file: string, mark: { viewBox: string; glyph: string }): Response {
  if (!isIconFile(file)) return new Response("Not found", { status: 404 });
  const svg = tileSvg(mark, { rounded: !SQUARE_ICONS.includes(file) });
  const px = ICON_FILES[file];
  const cache = { "cache-control": "public, max-age=86400" };
  if (px === null) return new Response(svg, { headers: { "content-type": "image/svg+xml", ...cache } });
  const image = new ImageResponse(<img src={svgDataUri(svg)} width={px} height={px} alt="" />, { width: px, height: px });
  image.headers.set("cache-control", cache["cache-control"]);
  return image;
}

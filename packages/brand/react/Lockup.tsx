import type { ComponentProps, ReactNode } from "react";
import { cx } from "./cx";
import { CODEFOX_WORDMARK, FOX_BYLINE, PRODUCT_ART } from "./product-art.data";

export type { ProductArt } from "./product-art.data";

/**
 * All drawn from one generated art file (`scripts/gen-product-art.mjs`), so no product keeps a copy under
 * `public/`. A lockup is used as shipped: outlined vectors, never re-set in a UI face.
 * `ground` pins one master for a canvas that does not follow the theme; left out, both are drawn and
 * `css/shell.css`'s `fx-cut-*` picks by the theme word on `<html>`, else the OS scheme.
 * Machine products (Pulse, Admin) carry no byline. Heights go through `--fx-lockup-h`, so a stylesheet can size it
 * where an inline px would outrank it. Server-renderable.
 */

export type ProductMarkProps = Omit<ComponentProps<"img">, "src" | "alt" | "width" | "height"> & {
  /** The product drawing its own mark, as a registry id (`packages/shared/src/apps/registry.ts`). */
  app: string;
  /** Square size in px; defaults to 24. */
  size?: number;
  /** Names the mark where it stands alone; decorative when left out. */
  alt?: string;
};

/** The product's square mark (the species head, or the machine glyph). */
export function ProductMark({ app, size = 24, alt, className, ...props }: ProductMarkProps) {
  const art = PRODUCT_ART[app];
  if (!art) return null;
  return (
    <img
      src={art.mark}
      alt={alt ?? ""}
      aria-hidden={alt ? undefined : true}
      draggable={false}
      width={size}
      height={size}
      className={className}
      {...props}
    />
  );
}

export type ProductLockupProps = {
  /** The product drawing its own lockup, as a registry id. */
  app: string;
  /** Pins one master; left out, both are drawn and the ground follows the theme. */
  ground?: "light" | "dark";
  /** Rendered cap-band height in px (the masters are ink-tight); a surface sizes it with `--fx-lockup-h`. */
  height?: number;
  /** The "by Codefox" byline beneath, as the rail head draws it; machine products carry none. */
  byline?: boolean;
  /** Overrides the accessible name (the art's own words, `label`, by default). */
  alt?: string;
  /** Additional classes on the wrapper, which reach both cuts. */
  className?: string;
};

/** The product's word-pair lockup (e.g. FENNEC · CRM), the shipped asset, never re-set text. */
export function ProductLockup({ app, ground, height = 20, byline = false, alt, className }: ProductLockupProps) {
  const art = PRODUCT_ART[app];
  if (!art) return null;
  const cuts =
    ground === "light"
      ? [{ src: art.lockupLight, cls: "fx-cut-light fx-cut-pin" }]
      : ground === "dark"
        ? [{ src: art.lockupDark, cls: "fx-cut-dark fx-cut-pin" }]
        : [
          { src: art.lockupLight, cls: "fx-cut-light" },
          { src: art.lockupDark, cls: "fx-cut-dark" },
        ];
  const lockup = (
    <span role="img" aria-label={alt ?? art.label} className={cx("fx-cut", className)}>
      {cuts.map((cut) => (
        <img key={cut.cls} src={cut.src} alt="" aria-hidden="true" draggable={false} className={cut.cls}
          style={{ height: `var(--fx-lockup-h, ${height}px)`, width: "auto" }} />
      ))}
    </span>
  );
  if (!byline) return lockup;
  return (
    <span className="fx-rail-lockup">
      {lockup}
      <CodefoxByline ground="dark" />
    </span>
  );
}

/**
 * An app as the suite calls it (`packages/shared/src/apps/places.ts`): its own mark and its place's name in type, where
 * the shipped lockup would say the product's name. For the rail, the drawer and the phone bar; sign-in, install and the
 * website keep `ProductLockup`.
 */
export function PlaceLockup({ mark, name, byline = false }: {
  /** The app's mark (`ProductMark`), or an install's own. */
  mark: ReactNode;
  /** The place's name, or an install's own. */
  name: string;
  /** The "by Codefox" byline beneath, as the rail head draws it. */
  byline?: boolean;
}) {
  const line = <span className="fx-place-lockup">{mark}<span className="fx-place-name">{name}</span></span>;
  if (!byline) return line;
  return (
    <span className="fx-rail-lockup">
      {line}
      <CodefoxByline ground="dark" />
    </span>
  );
}

export type CodefoxBylineProps = Omit<ComponentProps<"img">, "src" | "alt"> & {
  /** Pins one master; left out, both are drawn and the ground follows the theme. */
  ground?: "light" | "dark";
};

/** The den attribution device, "by Codefox": the shipped asset, whatever the species. */
export function CodefoxByline({ ground, className, ...props }: CodefoxBylineProps) {
  // `fx-rail-byline` is inert off the rail; a size anywhere else comes from the caller's className, which reaches
  // both cuts.
  if (ground) {
    return <img src={FOX_BYLINE[ground]} alt="by Codefox" draggable={false} className={cx("fx-rail-byline", className)} {...props} />;
  }
  return (
    <>
      <img src={FOX_BYLINE.light} alt="by Codefox" draggable={false} className={cx("fx-rail-byline", "fx-cut-light", className)} {...props} />
      <img src={FOX_BYLINE.dark} alt="" aria-hidden="true" draggable={false} className={cx("fx-rail-byline", "fx-cut-dark", className)} {...props} />
    </>
  );
}

/** The CODEFOX anchor wordmark (fox aside): exactly once per property, in place of the byline. */
export function CodefoxWordmark({ className, ...props }: Omit<ComponentProps<"img">, "src" | "alt">) {
  return (
    <>
      <img src={CODEFOX_WORDMARK.light} alt="Codefox" draggable={false} className={cx("fx-cut-light", className)} {...props} />
      <img src={CODEFOX_WORDMARK.ink} alt="" aria-hidden="true" draggable={false} className={cx("fx-cut-dark", className)} {...props} />
    </>
  );
}

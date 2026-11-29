import type { ComponentProps } from "react";
import { cx } from "./cx";
import { CODEFOX_WORDMARK, FOX_BYLINE, PRODUCT_ART } from "./product-art.data";

export type { ProductArt } from "./product-art.data";

/**
 * The suite's identity devices: every product's own mark, its word-pair lockup,
 * the den "by Codefox" byline and the parent's anchor wordmark, all drawn from
 * one generated art file (`react/product-art.data.ts`, `scripts/gen-product-art.mjs`)
 * so no product keeps a copy of any of it under `public/`.
 *
 * A lockup is use-as-shipped (brand.md §4): outlined vectors, never re-set in a
 * UI face. `ground` pins one master for a canvas that does not follow the theme
 * (the rail, which is the species' deep under den canon v9); left out, both
 * masters are drawn and `css/shell.css`'s `fx-cut-*` picks, by the product's own
 * theme word on `<html>` and, only when the root spells none, by the OS scheme.
 * On a canvas that is always one ground, pass `ground`; the spelling list
 * follows the products' theme configs.
 *
 * Machine products (Pulse, Admin) carry the machine lockup and no byline: they
 * are not *by* Codefox, they *are* Codefox (brand.md §1).
 *
 * Server-renderable (no hooks, no "use client"), so a shell can draw it in a
 * server component. Heights are inline through `--fx-lockup-h`, so a surface's
 * stylesheet sizes it where an inline px would outrank it (den-v9.css's rail
 * head measures 26px that way).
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

export type CodefoxBylineProps = Omit<ComponentProps<"img">, "src" | "alt"> & {
  /** Pins one master; left out, both are drawn and the ground follows the theme. */
  ground?: "light" | "dark";
};

/** The den attribution device, "by Codefox": the shipped asset, whatever the species. */
export function CodefoxByline({ ground, className, ...props }: CodefoxBylineProps) {
  // `fx-rail-byline` is inert off the rail (den-v9.css sizes it inside .fx-rail-lockup);
  // a size anywhere else comes from the caller's className, which reaches both cuts.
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

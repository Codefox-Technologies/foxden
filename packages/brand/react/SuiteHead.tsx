import type { ComponentProps } from "react";
import { cx } from "./cx";
import { SUITE_HEADS } from "./suite-heads.data";

export type SuiteHeadProps = Omit<ComponentProps<"img">, "src" | "alt"> & {
  /** The app, as a registry id (`packages/shared/src/apps/registry.ts`). */
  app: string;
  /** Names the head where it stands alone; decorative when left out. */
  alt?: string;
  /** Square size in px; left out, the caller sizes it with `className`. */
  size?: number;
  /** Sets the head on a small paper tile, for a table or a row of settings where every line starts with one. */
  tile?: boolean;
};

/** The machine family draws its own ink tile; a second one round it would only shrink the glyph. */
const SELF_GROUNDED = new Set(["pulse", "management"]);

/**
 * An app's logo: the app switcher's own art (`suite-heads.data.ts`), wherever one app shows another. With no `tile` it
 * has no ground and no ring, so it also serves a page that presents the apps themselves (the playground's front door
 * shows them like product shots). A server component. Draws nothing for an app with no head, except an empty tile,
 * which keeps a column of them in line.
 */
export function SuiteHead({ app, alt, size, tile = false, className, style, ...props }: SuiteHeadProps) {
  const src = Object.hasOwn(SUITE_HEADS, app) ? SUITE_HEADS[app] : undefined;
  if (!src && !tile) return null;
  const named = { alt: alt ?? "", "aria-hidden": alt ? undefined : (true as const) };
  if (!tile) return <img src={src} {...named} draggable={false} width={size} height={size} className={className} style={style} {...props} />;
  return (
    <span className={cx("fx-app-tile", className)} data-bare={SELF_GROUNDED.has(app) || undefined} style={size ? { width: size, height: size, ...style } : style}>
      {src && <img src={src} {...named} draggable={false} {...props} />}
    </span>
  );
}

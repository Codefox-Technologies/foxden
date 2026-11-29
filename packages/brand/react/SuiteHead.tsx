import type { ComponentProps } from "react";
import { SUITE_HEADS } from "./suite-heads.data";

export type SuiteHeadProps = Omit<ComponentProps<"img">, "src" | "alt"> & {
  /** The app, as a registry id (`packages/shared/src/apps/registry.ts`). */
  app: string;
  /** Names the head where it stands alone; decorative when left out. */
  alt?: string;
};

/**
 * An app's head alone, at any size: the app switcher's own art (`suite-heads.data.ts`), with no
 * tile and no ring, for a page that presents the apps themselves (the playground's front door
 * shows them like product shots). A server component; the caller sizes it with `className`.
 * Draws nothing for an app with no head.
 */
export function SuiteHead({ app, alt, className, ...props }: SuiteHeadProps) {
  const src = SUITE_HEADS[app];
  if (!src) return null;
  return <img src={src} alt={alt ?? ""} aria-hidden={alt ? undefined : true} draggable={false} className={className} {...props} />;
}

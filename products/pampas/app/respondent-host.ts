import type { CSSProperties } from "react";
import type { Theme } from "@codefoxai/pampas-core";

export const DEN_HOST_COLORS = {
  backgroundColor: "#FAF8F5",
  color: "#221F1A",
} as const;

export function respondentHostStyle(theme?: Partial<Theme>): CSSProperties {
  return {
    backgroundColor: theme?.background ?? DEN_HOST_COLORS.backgroundColor,
    color: theme?.text ?? DEN_HOST_COLORS.color,
    "--pf-bg-image": theme?.backgroundImage ? `url(${JSON.stringify(theme.backgroundImage)})` : "none",
  } as CSSProperties;
}

/**
 * The ground under a respondent's door that wears the app's chrome (/rights, /stop): the page,
 * a card centred on it, and the fine dot grid the renderer's doors stand on (styles.css), drawn in
 * the page's own ink so it follows whatever ground is under it.
 */
export const DOOR_GROUND =
  "flex min-h-dvh flex-col bg-bg px-4 py-8 text-fg bg-[radial-gradient(circle_at_1px_1px,color-mix(in_srgb,currentColor_13%,transparent)_1px,transparent_1.5px)] bg-size-[22px_22px] bg-center";

import { themePrePaintScript } from "@brand/react/theme-script";
import type { ThemeConfig } from "@brand/react/theme";

/**
 * The shared theme hook and the script that runs before paint both read this. Arctic offers Light and Dark
 * only, never "system". `data-den="v9"` goes with light, in the step that sets the class, so neither change
 * animates.
 */
export const themeConfig: ThemeConfig = {
  key: "recall-theme",
  event: "recall-theme-change",
  // Light is spelled too: the suite's lockup reads the root's own class before the system's scheme, and light
  // Arctic on a dark system must not draw the wrong one.
  classes: { dark: "dark", light: "light" },
  fallback: "dark",
  lightAttributes: { "data-den": "v9" },
};

export const themeScript = themePrePaintScript(themeConfig);

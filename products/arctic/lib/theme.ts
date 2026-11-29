import { themePrePaintScript } from "@brand/react/theme-script";
import type { ThemeConfig } from "@brand/react/theme";

/**
 * Arctic's theme, on the suite's preference model: the one config the shared
 * hook (`@brand/react/use-theme`) and the pre-paint script below both read.
 * The key and the unset default (dark) are the pre-paint script's, and `dark`
 * is the class Tailwind's `dark:` variant reads; light is the absence of it.
 * Arctic offers Light and Dark only, so the shared "system" preference is
 * never stored here and its surfaces stay two-state (the Sidebar's toggle and
 * the account menu's Light/Dark item), not the tri-state ThemeMenu.
 *
 * Den canon v9 is on only while Arctic draws light (`data-den="v9"` on
 * <html>, the attribute every v9 rule is scoped under; app/globals.css), so
 * it is the config's `lightAttributes`: the class and the attribute move in
 * the same frozen step the shared theme applies, so neither a toggle nor an
 * OS switch animates either change. The pre-paint script does the same on
 * load.
 */
export const themeConfig: ThemeConfig = {
  key: "recall-theme",
  event: "recall-theme-change",
  // Light is spelled too (`.light`, inert to Tailwind's `.dark` variant): the
  // suite's unpinned lockup pair (packages/brand/react/Lockup.tsx) reads the
  // root's own word before the OS scheme, and a light Arctic on a dark OS must
  // not draw the ink cut.
  classes: { dark: "dark", light: "light" },
  fallback: "dark",
  lightAttributes: { "data-den": "v9" },
};

export const themeScript = themePrePaintScript(themeConfig);

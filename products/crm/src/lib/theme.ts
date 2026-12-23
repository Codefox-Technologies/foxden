import { themePrePaintScript } from "@brand/react/theme-script";
import type { ThemeConfig } from "@brand/react/theme";

// The v9 look is light only, so the attribute its rules are scoped under is on only while Fennec draws
// light. The pre-paint script below sets the same before first paint.
export const themeConfig: ThemeConfig = {
  key: "fennec:theme",
  event: "fennec:theme-change",
  classes: { dark: "dark", light: "light" },
  lightAttributes: { "data-den": "v9" },
};

export const themeScript = themePrePaintScript(themeConfig);

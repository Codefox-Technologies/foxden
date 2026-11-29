import { themePrePaintScript } from "@brand/react/theme-script";
import type { ThemeConfig } from "@brand/react/theme";

// Den canon v9 is light only, so the attribute every
// v9 rule is scoped under is on only while Fennec draws light. Dark keeps today's look. The pre-paint
// script below sets the same before first paint; the state and sync are the shared hook's
// (`@brand/react/use-theme`).
export const themeConfig: ThemeConfig = {
  key: "fennec:theme",
  event: "fennec:theme-change",
  classes: { dark: "dark", light: "light" },
  lightAttributes: { "data-den": "v9" },
};

export const themeScript = themePrePaintScript(themeConfig);

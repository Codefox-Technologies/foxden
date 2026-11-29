import { themePrePaintScript } from "@brand/react/theme-script";
import type { ThemeConfig } from "@brand/react/theme";

// Admin's one theme config (packages/brand/react/use-theme.ts owns the state and the sync). Admin stays on den
// canon v9 in both themes: its dark is the same chassis with the machine's tokens turned
// (packages/brand/css/admin-v9-dark.css), so there are no light-only attributes to take off. The pre-paint script
// lays the same class before first paint.
export const themeConfig: ThemeConfig = {
  key: "admin:theme",
  event: "admin:theme-change",
  classes: { dark: "dark", light: "light" },
};

export const themeScript = themePrePaintScript(themeConfig);

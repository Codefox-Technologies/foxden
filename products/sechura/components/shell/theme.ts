import type { ThemeConfig } from "@/packages/brand/react/theme";

export const theme = {
  key: "sechura:theme",
  event: "sechura-theme",
  classes: { dark: "dark" },
  lightAttributes: { "data-den": "v9", "data-theme": "light" },
} satisfies ThemeConfig;

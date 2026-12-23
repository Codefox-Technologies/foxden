"use client";

import { ThemeMenu } from "@/packages/brand/react/ThemeMenu";
import { useTheme } from "@/packages/brand/react/use-theme";
import { theme } from "./theme";

export function ThemeSwitch() {
  const { pref, setPref } = useTheme(theme);
  return <ThemeMenu value={pref} onValueChange={setPref} />;
}

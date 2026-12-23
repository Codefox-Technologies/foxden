"use client";

import { useEffect, useState } from "react";
import { createTheme, type ResolvedTheme, type ThemeConfig, type ThemePref } from "./theme.ts";

type ThemeController = ReturnType<typeof createTheme>;

// One controller per storage key, however many times the config is spelled.
const byKey = new Map<string, ThemeController>();

function themeFor(config: ThemeConfig): ThemeController {
  const found = byKey.get(config.key);
  if (found) return found;
  const theme = createTheme(config);
  byKey.set(config.key, theme);
  return theme;
}

/**
 * Safe to run from every control: each step is idempotent, and an echoed storage write changes nothing, so no
 * further event fires.
 */
function useThemeEngine(config: ThemeConfig): ThemeController {
  const theme = themeFor(config);
  useEffect(() => {
    theme.apply(theme.getPref());
    const off = theme.subscribe(() => {});
    const onStorage = (event: StorageEvent) => {
      if (event.key === config.key || event.key === null) theme.setPref(theme.getPref());
    };
    window.addEventListener("storage", onStorage);
    return () => {
      off();
      window.removeEventListener("storage", onStorage);
    };
  }, [theme]);
  return theme;
}

export interface UseTheme {
  /** The viewer's choice, not the colour: "system" follows the OS live. */
  pref: ThemePref;
  /** What `pref` draws right now: "system" resolved against the OS. */
  resolved: ResolvedTheme;
  /** Stores the choice, applies it, and tells every other control. */
  setPref: (pref: ThemePref) => void;
}

/**
 * The suite's theme state, over the product's one config: the choice, persisted under the config's key and kept in
 * step across controls, tabs and the OS. The first render holds the fallback, so server and client hydrate the
 * same markup; the stored choice arrives with the first effect.
 */
export function useTheme(config: ThemeConfig): UseTheme {
  const theme = useThemeEngine(config);
  const [pref, setPrefState] = useState<ThemePref>(config.fallback ?? "system");
  useEffect(() => {
    setPrefState(theme.getPref());
    return theme.subscribe(setPrefState);
  }, [theme]);
  return { pref, resolved: theme.resolve(pref), setPref: theme.setPref };
}

/**
 * Mount once, in the layout that outlives every page: keeps the theme applied on pages that draw no control of
 * their own. Renders nothing. Its props are all strings, so a server layout can place it directly.
 */
export function ThemeSync(config: ThemeConfig): null {
  useThemeEngine(config);
  return null;
}

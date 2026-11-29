import { SUITE_THEME_COOKIE } from "./suite-theme.ts";
import type { ThemeConfig } from "./theme.ts";

/**
 * The pre-paint script for a theme's config: reads the same key, resolves
 * "system" against the OS, and lays the same classes and light-mode attributes
 * `createTheme().apply` lays, so the stored choice is what first paints and no
 * control needs to have mounted. The product keeps the string wherever its
 * root lays scripts; because key, classes and attributes are the config's own,
 * the script and the hook cannot disagree.
 */
export function themePrePaintScript({ key, classes, lightAttributes, fallback = "system", shared = true }: ThemeConfig): string {
  // The person's choice anywhere in the suite wins over this product's stored one, exactly as `getPref` reads it.
  const suite = shared
    ? `try{var m=document.cookie.match(/(?:^|;\\s*)${SUITE_THEME_COOKIE}=(dark|light|system)(?:;|$)/);if(m)p=m[1];}catch(e){}`
    : "";
  const attrs = Object.entries(lightAttributes ?? {})
    .map(([name, value]) => `if(d){r.removeAttribute('${name}');}else{r.setAttribute('${name}','${value}');}`)
    .join("");
  return `(function(){var p='${fallback}';try{var v=window.localStorage.getItem('${key}');if(v==='dark'||v==='light'||v==='system')p=v;}catch(e){}${suite}var d=p==='dark'||(p==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);var r=document.documentElement;r.classList.toggle('${classes.dark}',d);${classes.light ? `r.classList.toggle('${classes.light}',!d);` : ""}${attrs}})();`;
}

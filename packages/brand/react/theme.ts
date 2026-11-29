import { safeLocal } from "./storage.ts";
import { readSuiteTheme, writeSuiteTheme } from "./suite-theme.ts";

/**
 * The System/Light/Dark preference. Stores the preference, not the colour, so
 * "system" follows the OS live; one event keeps every control in step. The
 * pre-paint script stays each product's own: it must run before any module.
 */

export type ThemePref = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export type ThemeConfig = {
  /** localStorage key — the same one the product's pre-paint script reads. */
  key: string;
  event: string;
  /** Class on <html> per resolved theme; omit `light` when light is "no class". */
  classes: { dark: string; light?: string };
  /**
   * Attributes on <html> while the page draws light, removed while it draws dark. Den canon v9 is
   * light only, so a product with a dark theme passes `{ "data-den": "v9" }`: the attribute moves in
   * the same frozen step as the class, so neither a toggle nor an OS switch animates either change.
   * The product's pre-paint script sets it too, before first paint.
   */
  lightAttributes?: Record<string, string>;
  fallback?: ThemePref;
  /**
   * Follow the person across the suite (`suite-theme.ts`): their last choice in any product wins over this
   * product's stored one, and a choice made here is carried to the others. On unless a product says false.
   */
  shared?: boolean;
};

const PREFS: readonly ThemePref[] = ["system", "light", "dark"];

export function createTheme({ key, event, classes, lightAttributes, fallback = "system", shared = true }: ThemeConfig) {
  const media = () => window.matchMedia("(prefers-color-scheme: dark)");

  function getPref(): ThemePref {
    // The person's choice anywhere in the suite, when there is one; else what this product stored.
    const suite = shared ? readSuiteTheme() : null;
    if (suite) return suite;
    const stored = safeLocal.get(key);
    return PREFS.find((p) => p === stored) ?? fallback;
  }

  function resolve(pref: ThemePref): ResolvedTheme {
    if (pref !== "system") return pref;
    return typeof window !== "undefined" && media().matches ? "dark" : "light";
  }

  function apply(pref: ThemePref): void {
    if (typeof document === "undefined") return;
    const resolved = resolve(pref);
    const root = document.documentElement;
    // Freeze transitions, or `transition-colors` controls show both themes for 150ms.
    const freeze = document.createElement("style");
    freeze.textContent = "*,*::before,*::after{transition:none!important}";
    document.head.appendChild(freeze);
    root.classList.toggle(classes.dark, resolved === "dark");
    if (classes.light) root.classList.toggle(classes.light, resolved === "light");
    for (const [name, value] of Object.entries(lightAttributes ?? {})) {
      if (resolved === "light") root.setAttribute(name, value);
      else root.removeAttribute(name);
    }
    // Force a style flush while frozen, so removing the freeze animates nothing.
    void window.getComputedStyle(document.body).opacity;
    freeze.remove();
  }

  function setPref(pref: ThemePref): void {
    safeLocal.set(key, pref);
    if (shared) writeSuiteTheme(pref);
    apply(pref);
    window.dispatchEvent(new Event(event));
  }

  /** Also re-applies OS changes under "system", so the page follows with no control mounted. */
  function subscribe(fn: (pref: ThemePref) => void): () => void {
    const onChange = () => fn(getPref());
    const onSystem = () => {
      if (getPref() !== "system") return;
      apply("system");
      fn("system");
    };
    // A choice made in another product arrives as a cookie, which fires no event: coming back to this tab is
    // when it is looked for, and only a real change repaints.
    let seen = getPref();
    const onReturn = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const now = getPref();
      if (now === seen) return;
      seen = now;
      apply(now);
      fn(now);
    };
    const onOwn = () => {
      seen = getPref();
      onChange();
    };
    const mql = media();
    window.addEventListener(event, onOwn);
    mql.addEventListener("change", onSystem);
    if (shared && typeof document !== "undefined" && typeof document.addEventListener === "function") document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener(event, onOwn);
      mql.removeEventListener("change", onSystem);
      if (shared && typeof document !== "undefined" && typeof document.removeEventListener === "function") document.removeEventListener("visibilitychange", onReturn);
    };
  }

  return { getPref, resolve, apply, setPref, subscribe };
}

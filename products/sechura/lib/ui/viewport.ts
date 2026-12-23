/**
 * The server's guess at the window's width, so a phone's first paint of a table doesn't jump. From a
 * cookie the page sets, else a phone's user agent.
 */
export const VIEWPORT_COOKIE = "sx-vw";

/** Below this the shell has no rail and the table's width is the window's, less the page's gutters. */
const NO_RAIL = 900;
/** The most common phone width, when there is no cookie yet. */
const PHONE_GUESS = 390;
/** The page's side gutters plus the grid's border, on a screen without the rail. */
const PHONE_CHROME = 34;

/** The cookie's, else a phone's guess from its user agent, else null. */
export function viewportHint(cookie: string | undefined, userAgent: string | null): number | null {
  const n = Number(cookie);
  if (Number.isInteger(n) && n >= 240 && n <= 8000) return n;
  return userAgent && /\b(iPhone|iPod|Mobile|Android.+Mobile)\b/.test(userAgent) && !/\biPad\b/.test(userAgent) ? PHONE_GUESS : null;
}

export function tableRectFor(viewport: number | null): { width: number; height: number } | undefined {
  if (viewport === null || viewport >= NO_RAIL) return undefined;
  return { width: Math.max(200, viewport - PHONE_CHROME), height: 720 };
}

/** For a year; nothing else reads it. */
export function rememberViewport(): void {
  if (typeof document === "undefined") return;
  const w = Math.round(window.innerWidth);
  if (document.cookie.split("; ").includes(`${VIEWPORT_COOKIE}=${w}`)) return;
  document.cookie = `${VIEWPORT_COOKIE}=${w}; path=/; max-age=31536000; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
}

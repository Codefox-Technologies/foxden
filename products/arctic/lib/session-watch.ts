import { BASE_PATH, withoutBasePath } from "@codefox/shared/http/base-path";

/**
 * When the session ends under an open tab (the suite signed out in another product, or the day is up), Arctic's own
 * API answers 401 with `x-session: none` (`unauthorizedApi`). Without this the page stays drawn around calls that
 * all fail. The first such answer sends the tab to the sign-in page, keeping where it was, with a full navigation
 * (never the client router, which would draw the same page again from its cache).
 */
export function installSessionWatch(): void {
  if (typeof window === "undefined") return;
  const w = window as Window & { __fxSessionWatch?: boolean };
  if (w.__fxSessionWatch) return;
  w.__fxSessionWatch = true;
  const nativeFetch = window.fetch.bind(window);
  let leaving = false;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await nativeFetch(input, init);
    if (res.status === 401 && !leaving && res.headers.get("x-session") === "none" && sameOrigin(res.url)) {
      leaving = true;
      window.location.assign(signInUrl(window.location));
    }
    return res;
  }) as typeof fetch;
}

function sameOrigin(url: string): boolean {
  try {
    return new URL(url, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

/** The sign-in page under this app's base path, carrying the page the tab was on. */
export function signInUrl(at: { pathname: string; search: string; hash: string }, base: string = BASE_PATH): string {
  const own = `${withoutBasePath(at.pathname, base)}${at.search}${at.hash}`;
  return `${base}/signin?callbackUrl=${encodeURIComponent(own || "/")}`;
}

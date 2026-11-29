import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";

/**
 * Resolve the safe, same-origin destination for a completed sign-in: Auth.js's `callbackUrl` when it is a
 * same-origin path, else home. (Earlier this also rebuilt a pending MCP `/oauth/authorize` request;
 * Arctic's own MCP OAuth was retired that day for the codefox gateway.)
 *
 * Auth.js writes `callbackUrl` as an absolute URL (`https://meet.example/settings/x`), which the path check alone
 * refuses, so every deep link landed on `/`. An absolute URL on this app's own origin is read as its path, query and
 * fragment; any other origin still lands on home. `ownOrigin` is the public origin (`appBaseOr` on the server); in
 * the browser it defaults to the page's own.
 */
export function signInReturnPath(searchParams: URLSearchParams, ownOrigin?: string): string {
  const raw = searchParams.get("callbackUrl");
  return safeReturnPath(sameOriginPath(raw, ownOrigin ?? browserOrigin()) ?? raw) ?? "/";
}

function browserOrigin(): string | undefined {
  return typeof window === "undefined" ? undefined : window.location.origin;
}

/** `raw` reduced to its path when it is an absolute http(s) URL on `origin`; otherwise null. */
function sameOriginPath(raw: string | null, origin: string | undefined): string | null {
  if (!raw || !origin || !/^https?:\/\//i.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.origin !== new URL(origin).origin) return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";

/**
 * Auth.js writes `callbackUrl` as an absolute URL, so one on this app's own origin is read as its path; any
 * other origin lands on home. `ownOrigin` is the public origin, by default the page's own.
 */
export function signInReturnPath(searchParams: URLSearchParams, ownOrigin?: string): string {
  const raw = searchParams.get("callbackUrl");
  return safeReturnPath(sameOriginPath(raw, ownOrigin ?? browserOrigin()) ?? raw) ?? "/";
}

function browserOrigin(): string | undefined {
  return typeof window === "undefined" ? undefined : window.location.origin;
}

/** Null when it is not on `origin`. */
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

import { oauthCookieOptions } from "./oauth-state-cookie.ts";

/**
 * Where a signed-out visitor was headed, carried through sign-in and back. Every hop re-validates with
 * `safeReturnPath`: the value came from a URL or cookie, and a redirect right after authentication is where an
 * open redirect does the most harm.
 */

/** The request header a product's proxy sets to the path being requested. */
export const REQUEST_PATH_HEADER = "x-codefox-request-path";

const MAX_LENGTH = 2048;
const PROBE_ORIGIN = "http://return-path.invalid";

/**
 * `raw` as a same-origin relative path, or `null`. Refused: anything not starting with exactly one `/`; any
 * backslash (browsers read `\` as `/`); any control character (the URL parser strips tab, CR and LF, so `/\t/host`
 * becomes `//host`); anything that still resolves off-origin or to a `//` path once parsed (`/.//host`).
 */
export function safeReturnPath(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_LENGTH) return null;
  if (raw[0] !== "/" || raw[1] === "/") return null;
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw, PROBE_ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== PROBE_ORIGIN || url.pathname.startsWith("//")) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** `/login`, carrying `requested` as `?next=` when it is a safe path worth returning to. */
export function loginPathWithReturn(requested: unknown, loginPath = "/login"): string {
  const next = safeReturnPath(requested);
  return next && next !== "/" ? `${loginPath}?next=${encodeURIComponent(next)}` : loginPath;
}

/** Without Next's `_rsc` cache-buster, which is not part of where the person was. */
export function requestPathOf(url: URL): string {
  const search = new URLSearchParams(url.search);
  search.delete("_rsc");
  const query = search.toString();
  return query ? `${url.pathname}?${query}` : url.pathname;
}

/** `lax`: Admin's return is a cross-site top-level GET. */
export function returnCookieOptions(secure: boolean) {
  return oauthCookieOptions(secure);
}

export function clearedReturnCookieOptions(secure: boolean) {
  return { ...oauthCookieOptions(secure), maxAge: 0 };
}

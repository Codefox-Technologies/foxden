/**
 * The outsider namespace (design §11.3, §16) and which host serves it. Everything a person outside the
 * organisation opens lives under `/r/`: room links (`/r/<token>/...`), and three reserved first segments,
 * `_f` (an artifact's frame), `_m` (its media) and `_s` (share links). Tokens are 22 or 43 characters, so
 * a token is never one of those. In the App Router a folder named `_f` is private and never routes: a
 * route at `/r/_f/...` lives in a folder named `%5Ff`.
 *
 * With `LIBRARY_ROOMS_ORIGIN` set (lib/config/env.ts), the rooms host serves `/r/**` and `/_next/static/**`
 * and answers 404 to everything else, and BASE_URL redirects `/r/**` there with 308. Without it, `/r/**`
 * is served on BASE_URL. On either host a request under `/r/` arrives without the member's session cookie
 * (proxy.ts takes it off), so nothing an outsider opens can run as a member, even on a shared origin.
 *
 * **Trailing slashes.** The old data room's grammar is `/r/<t>/` for a room's home, the
 * opposite of Next's own rule (`/x/` redirected to `/x` with 308), so next.config.ts turns Next's rule
 * off (`skipTrailingSlashRedirect`) and this module keeps it for every path outside `/r/`: the app
 * answers exactly as it did. Under `/r/` a trailing slash is left as the request sent it.
 */

export const RESERVED_SEGMENTS = ["_f", "_m", "_s"] as const;

/** A room or share link's token: base64url, 22 characters (the old data room's links) or 43 (32 bytes). */
export function isOutsideToken(segment: string): boolean {
  return /^(?:[A-Za-z0-9_-]{22}|[A-Za-z0-9_-]{43})$/.test(segment);
}

export function isOutsidePath(pathname: string): boolean {
  return pathname === "/r" || pathname.startsWith("/r/");
}

/** The member's session cookie (lib/auth/cookies.ts's SESSION_COOKIE; proxy.test.ts holds them equal). */
export const MEMBER_SESSION_COOKIE = "library_session";

/** What the proxy marked with the request path before rooms: every path but these (the page guard's `next`). */
/** A control character, as a path carries one: percent-encoded (`%00` to `%1F`, `%7F`). */
const CONTROL_IN_PATH = /%(?:[01][0-9a-f]|7f)/i;
const NOT_A_PAGE = /^\/(?:api\/|_next\/static|_next\/image|favicon\.ico)/;

export type HostRoute =
  /** The app host, a page: marked with its path for the page guard, as before rooms. */
  | { kind: "page" }
  /** Served untouched. */
  | { kind: "pass" }
  /** `/r/**` where it is served: without the member's session. */
  | { kind: "outside" }
  /** 308: `/r/**` on the app host while the rooms have a host of their own (absolute), or a path outside `/r/` without its trailing slash (relative to the request). */
  | { kind: "redirect"; location: string }
  /** The rooms host, anything else: 404, no session read, no cookie set. */
  | { kind: "refuse" };

/** Whether a request's Host header names the rooms origin (its port spelled or left default). */
function isRoomsHost(host: string | null, rooms: URL): boolean {
  if (!host) return false;
  try {
    return new URL(`${rooms.protocol}//${host}`).host === rooms.host;
  } catch {
    return false;
  }
}

/** Where a request goes, from its path, its Host header and the rooms origin (`roomsOrigin()`, null when unset). */
export function routeFor(url: { pathname: string; search: string }, host: string | null, roomsOrigin: string | null): HostRoute {
  // No address holds a control character (a NUL Postgres refuses as text): "not found" before any route looks it up.
  if (CONTROL_IN_PATH.test(url.pathname)) return { kind: "refuse" };
  const outside = isOutsidePath(url.pathname);
  // Next's own trailing-slash rule, kept outside `/r/` (it is off in next.config.ts for the rooms' grammar).
  if (!outside && url.pathname.length > 1 && url.pathname.endsWith("/")) return { kind: "redirect", location: `${url.pathname.replace(/\/+$/, "") || "/"}${url.search}` };
  if (roomsOrigin) {
    const rooms = new URL(roomsOrigin);
    if (isRoomsHost(host, rooms)) {
      if (outside) return { kind: "outside" };
      return url.pathname.startsWith("/_next/static/") ? { kind: "pass" } : { kind: "refuse" };
    }
    if (outside) return { kind: "redirect", location: `${rooms.origin}${url.pathname}${url.search}` };
  }
  if (outside) return { kind: "outside" };
  return NOT_A_PAGE.test(url.pathname) ? { kind: "pass" } : { kind: "page" };
}

/** A Cookie header without the member's session, or null when nothing is left. */
export function withoutMemberSession(cookie: string | null): string | null {
  if (!cookie) return null;
  const kept = cookie
    .split(";")
    .map((c) => c.trim())
    .filter((c) => c && c.split("=", 1)[0]!.trim() !== MEMBER_SESSION_COOKIE);
  return kept.length ? kept.join("; ") : null;
}

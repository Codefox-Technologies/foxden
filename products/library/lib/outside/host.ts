/**
 * `/r/` holds room links and four reserved first segments, `_c` (the client door), `_f`, `_m` and `_s`; tokens are 22 or 43
 * characters, so never one of those. A request under `/r/` arrives without the member's session cookie
 * (proxy.ts), so nothing an outsider opens can run as a member.
 * A room's home is `/r/<t>/`, the opposite of Next's own rule, so next.config.ts turns that rule off and
 * this module keeps it for every path outside `/r/`.
 */

/** A room or share link's token: base64url, 22 characters (the old data room's links) or 43 (32 bytes). */
export function isOutsideToken(segment: string): boolean {
  return /^(?:[A-Za-z0-9_-]{22}|[A-Za-z0-9_-]{43})$/.test(segment);
}

function isOutsidePath(pathname: string): boolean {
  return pathname === "/r" || pathname.startsWith("/r/");
}

/** Must equal lib/auth/cookies.ts's SESSION_COOKIE. */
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

/**
 * `forwardedHost` is read for `/r/**` alone. When a server action redirects, Next fetches the page from
 * this server with its own address as Host; read by Host alone, that met a 308 to the rooms origin and
 * lost the visitor's cookies. It can only make a `/r/` request the rooms host's, where no member's session
 * is served.
 */
export function routeFor(url: { pathname: string; search: string }, host: string | null, roomsOrigin: string | null, forwardedHost: string | null = null): HostRoute {
  // No address holds a control character (a NUL Postgres refuses as text): "not found" before any route looks it up.
  if (CONTROL_IN_PATH.test(url.pathname)) return { kind: "refuse" };
  const outside = isOutsidePath(url.pathname);
  // Next's own trailing-slash rule, kept outside `/r/` (it is off in next.config.ts for the rooms' grammar).
  if (!outside && url.pathname.length > 1 && url.pathname.endsWith("/")) return { kind: "redirect", location: `${url.pathname.replace(/\/+$/, "") || "/"}${url.search}` };
  if (roomsOrigin) {
    const rooms = new URL(roomsOrigin);
    if (isRoomsHost(host, rooms) || (outside && isRoomsHost(forwardedHost, rooms))) {
      if (outside) return { kind: "outside" };
      // The bare address is what a client types: it leads to their door.
      if (url.pathname === "/") return { kind: "redirect", location: "/r/_c" };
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

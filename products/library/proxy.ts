import { NextResponse, type NextRequest } from "next/server";
import { REQUEST_PATH_HEADER, requestPathOf } from "@codefox/shared/auth/return-path.ts";
import { securityHeaderMap } from "@codefox/shared/http/security-headers.mjs";
import { showsSignedOutCard, signedOutCard } from "@/lib/brand/link-preview";
import { env, roomsOrigin } from "@/lib/config/env";
import { routeFor, withoutMemberSession } from "@/lib/outside/host";

/**
 * Tells the page guard which path a request was for, so a signed-out visitor lands on
 * `/login?next=<path>` and comes back to it. `set`, never `append`: a value the browser sent under
 * the same name is overwritten, and the guard re-validates whatever arrives anyway.
 *
 * And routes by host (lib/outside/host.ts): the rooms host, when there is one, serves only `/r/**`
 * (404 for the rest, nothing read, no cookie set), the app host sends `/r/**` there, and a request
 * under `/r/` reaches its route without the member's session cookie.
 *
 * And answers the two 301s of a room's address grammar that a page cannot (lib/rooms/aliases.ts): a room
 * link without its trailing slash, and a room item's old address. Only a path shaped like one is looked up.
 *
 * And the old data room's admin page, `/r/_admin/<token>`: the founder's own, never sent
 * to anyone outside. When the token's SHA-256 is an import's (lib/import/data-room.ts; the lookup is lib/rooms/aliases.ts'), it leads to the rooms
 * list on the app's own host, behind sign-in, with no referrer, so the token never travels on; any other
 * answers the same 404 as an unknown room.
 *
 * And answers a link-preview fetcher (Slack, WhatsApp, LinkedIn...) on an address behind sign-in with the
 * generic Vulpes card, instead of the sign-in redirect it would follow to Admin's page (lib/brand/link-preview.ts).
 */
export async function proxy(req: NextRequest): Promise<NextResponse> {
  if (showsSignedOutCard(req, roomsOrigin())) return signedOutCard(env().BASE_URL);
  const route = routeRequest(req, roomsOrigin());
  const admin = OLD_ADMIN.exec(req.nextUrl.pathname);
  if (admin && route.headers.get("x-middleware-next") === "1" && (req.method === "GET" || req.method === "HEAD")) {
    const [{ isOldAdminToken }, { getDb }] = await Promise.all([import("@/lib/rooms/aliases"), import("@/lib/db/client")]);
    if (await isOldAdminToken(getDb(), admin[1]!)) return new NextResponse(null, { status: 302, headers: { location: `${env().BASE_URL.replace(/\/+$/, "")}/rooms`, "cache-control": "no-store", ...NO_REFERRER } });
  }
  if (route.headers.get("x-middleware-next") === "1" && ROOM_ADDRESS.test(req.nextUrl.pathname) && (req.method === "GET" || req.method === "HEAD")) {
    const bare = !req.nextUrl.pathname.includes("/doc/");
    if (!bare || req.method === "GET") {
      const [{ roomRedirect }, { getDb }] = await Promise.all([import("@/lib/rooms/aliases"), import("@/lib/db/client")]);
      const location = await roomRedirect(getDb(), req.nextUrl.pathname, req.nextUrl.search);
      // Absolute, as Next wants it from a proxy; it answers a same-origin one as the path alone.
      if (location) return new NextResponse(null, { status: 301, headers: { location: new URL(location, req.nextUrl).toString(), "cache-control": "no-store", ...NO_REFERRER } });
    }
  }
  return route;
}

/** A redirect that must not carry a room's token on: the shared baseline, with the referrer off. */
const NO_REFERRER = securityHeaderMap({ framing: "leave", referrer: "no-referrer" });

/** The old data room's admin page and the calls under it:`/r/_admin/<token>[/...]`. */
const OLD_ADMIN = /^\/r\/_admin\/([^/]{24,200})(?:\/.*)?$/;

/** `/r/<token>` (no trailing slash) and `/r/<token>/doc/<name>`: the addresses that may answer 301. */
const ROOM_ADDRESS = /^\/r\/(?:[A-Za-z0-9_-]{22}|[A-Za-z0-9_-]{43})(?:\/doc\/[^/]+)?$/;

/** The proxy with the rooms origin given (proxy.test.ts). */
export function routeRequest(req: NextRequest, rooms: string | null): NextResponse {
  const route = routeFor(req.nextUrl, req.headers.get("host"), rooms);
  switch (route.kind) {
    case "refuse":
      return new NextResponse("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
    case "redirect":
      return NextResponse.redirect(new URL(route.location, req.nextUrl), 308);
    case "pass":
      return NextResponse.next();
    case "outside": {
      const headers = new Headers(req.headers);
      const cookie = withoutMemberSession(req.headers.get("cookie"));
      if (cookie) headers.set("cookie", cookie);
      else headers.delete("cookie");
      return NextResponse.next({ request: { headers } });
    }
    case "page": {
      const headers = new Headers(req.headers);
      headers.set(REQUEST_PATH_HEADER, requestPathOf(req.nextUrl));
      return NextResponse.next({ request: { headers } });
    }
  }
}

/**
 * Every page and `/r/**`, and the API only when a request carries no body. The rooms host must answer
 * 404 to the API too, but Next buffers the whole body of any request its proxy sees, and past 10 MB
 * cuts it short: a file upload through here would arrive truncated. So a request with a body reaches
 * the API as before. On the rooms host it meets the API's own checks (the routes that set a cookie or
 * take an upload refuse another origin; the rest want a member's session, which a browser never sends
 * to another host, or a key), and the rooms' vhost must pass only `/r/` and `/_next/static/`.
 * `/_next/static` never comes here: both hosts serve it.
 */
export const config = {
  matcher: [
    "/((?!api/|_next/static).*)",
    { source: "/api/:path*", missing: [{ type: "header", key: "content-length" }, { type: "header", key: "transfer-encoding" }] },
  ],
};

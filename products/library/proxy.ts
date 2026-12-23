import { NextResponse, type NextRequest } from "next/server";
import { REQUEST_PATH_HEADER, requestPathOf } from "@codefox/shared/auth/return-path.ts";
import { securityHeaderMap } from "@codefox/shared/http/security-headers.mjs";
import { showsSignedOutCard, signedOutCard } from "@/lib/brand/link-preview";
import { env, roomsOrigin } from "@/lib/config/env";
import { routeFor, withoutMemberSession } from "@/lib/outside/host";

/**
 * The path header is `set`, never `append`, so a value the browser sent under that name is overwritten. A
 * request under `/r/` reaches its route without the member's session cookie, and the rooms host serves
 * nothing else. The old admin address leads to the app's own host with no referrer, so its token never
 * travels on, and any other token answers the same 404 as an unknown room.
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

export function routeRequest(req: NextRequest, rooms: string | null): NextResponse {
  const route = routeFor(req.nextUrl, req.headers.get("host"), rooms, req.headers.get("x-forwarded-host"));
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
 * The API only when a request carries no body: Next buffers the body of any request its proxy sees and
 * cuts it at 10 MB, so an upload would arrive truncated. A request with a body on the rooms host meets the
 * API's own checks, and the rooms' vhost must pass only `/r/` and `/_next/static/`.
 */
export const config = {
  matcher: [
    "/((?!api/|_next/static).*)",
    { source: "/api/:path*", missing: [{ type: "header", key: "content-length" }, { type: "header", key: "transfer-encoding" }] },
  ],
};

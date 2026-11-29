import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import { REQUEST_PATH_HEADER } from "@codefox/shared/auth/return-path.ts";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { config, routeRequest } from "@/proxy";
import { isOutsideToken, MEMBER_SESSION_COOKIE, RESERVED_SEGMENTS } from "./host";

/**
 * proxy.ts by host (lib/outside/host.ts): the rooms host serves `/r/**` alone, reads no session and sets
 * no cookie; the app host sends `/r/**` there; and without a rooms origin everything is as it was.
 */
const APP = "https://library.example.test";
const ROOMS = "https://rooms.example.test";
const ask = (url: string, headers: Record<string, string> = {}) => new NextRequest(url, { headers: { host: new URL(url).host, ...headers } });
const passed = (res: Response) => res.headers.get("x-middleware-next") === "1";
/** The request headers the route will see, when the proxy rewrote them. */
const forwarded = (res: Response, name: string) =>
  (res.headers.get("x-middleware-override-headers") ?? "").split(",").includes(name) ? res.headers.get(`x-middleware-request-${name}`) : undefined;

describe("the rooms host", () => {
  it("answers 404 to everything but /r/**, with nothing read and no cookie set", async () => {
    for (const path of ["/", "/s/x", "/api/mcp", "/login", "/p/pge_1", "/settings", "/_next/image?url=%2Fx", "/favicon.ico", "/rooms"]) {
      const res = routeRequest(ask(`${ROOMS}${path}`, { cookie: `${SESSION_COOKIE}=member-token` }), ROOMS);
      expect(res.status, path).toBe(404);
      expect(passed(res), path).toBe(false);
      expect(res.headers.get("set-cookie"), path).toBeNull();
      expect(await res.text()).toBe("Not found");
    }
  });

  it("passes /r/** to its routes, without the member's session cookie and with every other", () => {
    for (const path of ["/r/x", "/r", "/r/abcdefghijklmnopqrstuv/doc/terms?asked=1", "/r/_s/link"]) {
      const res = routeRequest(ask(`${ROOMS}${path}`), ROOMS);
      expect(passed(res), path).toBe(true);
      expect(res.headers.get("set-cookie"), path).toBeNull();
    }
    const both = routeRequest(ask(`${ROOMS}/r/x`, { cookie: `${SESSION_COOKIE}=member-token; library_visit=v1` }), ROOMS);
    expect(forwarded(both, "cookie")).toBe("library_visit=v1");
    const only = routeRequest(ask(`${ROOMS}/r/x`, { cookie: `${SESSION_COOKIE}=member-token` }), ROOMS);
    expect(passed(only)).toBe(true);
    expect(forwarded(only, "cookie")).toBeUndefined();
    expect(only.headers.get("x-middleware-override-headers")).not.toContain("cookie");
  });

  it("is the rooms origin's host, whether or not the request spells its default port", () => {
    expect(routeRequest(ask(`${ROOMS}/`, { host: "rooms.example.test:443" }), ROOMS).status).toBe(404);
    expect(routeRequest(ask(`${ROOMS}/`, { host: "ROOMS.example.test" }), ROOMS).status).toBe(404);
    // Another port is another origin, and is the app's (as any host but the rooms' is).
    expect(passed(routeRequest(ask(`${ROOMS}/`, { host: "rooms.example.test:8443" }), ROOMS))).toBe(true);
  });
});

describe("the app host", () => {
  it("redirects /r/** to the rooms host with 308, keeping the path and the query", () => {
    const res = routeRequest(ask(`${APP}/r/abcdefghijklmnopqrstuv/doc/x?asked=1`), ROOMS);
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`${ROOMS}/r/abcdefghijklmnopqrstuv/doc/x?asked=1`);
    expect(routeRequest(ask(`${APP}/r`), ROOMS).headers.get("location")).toBe(`${ROOMS}/r`);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("serves its own pages as before, /rooms included, marked with their path", () => {
    for (const path of ["/", "/rooms", "/login", "/p/pge_1?v=2"]) {
      const res = routeRequest(ask(`${APP}${path}`, { cookie: `${SESSION_COOKIE}=member-token` }), ROOMS);
      expect(passed(res), path).toBe(true);
      expect(forwarded(res, REQUEST_PATH_HEADER), path).toBe(path);
      expect(forwarded(res, "cookie"), path).toBe(`${SESSION_COOKIE}=member-token`);
    }
  });

  it("without a rooms origin serves /r/** itself, still without the member's session, and the rest exactly as before", () => {
    const outside = routeRequest(ask(`${APP}/r/x`, { cookie: `${SESSION_COOKIE}=member-token; theme=ink` }), null);
    expect(passed(outside)).toBe(true);
    expect(forwarded(outside, "cookie")).toBe("theme=ink");
    expect(forwarded(outside, REQUEST_PATH_HEADER)).toBeUndefined();

    const page = routeRequest(ask(`${APP}/s/sales?tab=trash`), null);
    expect(forwarded(page, REQUEST_PATH_HEADER)).toBe("/s/sales?tab=trash");
    // What the old matcher left alone, the proxy still leaves alone: no header is rewritten.
    for (const path of ["/api/mcp", "/api/health", "/_next/image?url=%2Fx", "/favicon.ico"]) {
      const res = routeRequest(ask(`${APP}${path}`), null);
      expect(passed(res), path).toBe(true);
      expect(res.headers.get("x-middleware-override-headers"), path).toBeNull();
    }
  });
});

describe("trailing slashes (next.config.ts's skipTrailingSlashRedirect)", () => {
  it("outside /r/ answer as Next did: 308 to the path without its slash, keeping the query", () => {
    for (const rooms of [ROOMS, null]) {
      const res = routeRequest(ask(`${APP}/s/sales/?tab=trash`), rooms);
      expect(res.status).toBe(308);
      expect(res.headers.get("location")).toBe(`${APP}/s/sales?tab=trash`);
      expect(routeRequest(ask(`${APP}/rooms//`), rooms).headers.get("location")).toBe(`${APP}/rooms`);
      expect(passed(routeRequest(ask(`${APP}/`), rooms))).toBe(true);
    }
  });

  it("under /r/ a room's home keeps its slash: the old data room's grammar is /r/<t>/", () => {
    const home = routeRequest(ask(`${APP}/r/abcdefghijklmnopqrstuv/?asked=1`), null);
    expect(passed(home)).toBe(true);
    expect(home.headers.get("location")).toBeNull();
    expect(passed(routeRequest(ask(`${ROOMS}/r/abcdefghijklmnopqrstuv/`), ROOMS))).toBe(true);
  });
});

describe("what reaches the proxy", () => {
  const matches = (url: string, headers: Record<string, string> = {}) => unstable_doesMiddlewareMatch({ config, url, headers });

  it("every page and /r/**, never /_next/static (both hosts serve it)", () => {
    for (const path of ["/", "/login", "/s/x", "/r/x", "/r", "/_next/image", "/favicon.ico"]) expect(matches(`${ROOMS}${path}`), path).toBe(true);
    expect(matches(`${ROOMS}/_next/static/chunks/app.js`)).toBe(false);
  });

  it("the API only without a body: Next buffers a body its proxy sees and cuts it short past 10 MB, so uploads never meet it", () => {
    expect(matches(`${ROOMS}/api/mcp`)).toBe(true);
    expect(matches(`${ROOMS}/api/health`)).toBe(true);
    expect(matches(`${APP}/api/files`, { "content-length": "524288000" })).toBe(false);
    expect(matches(`${APP}/api/transfer/tok`, { "transfer-encoding": "chunked" })).toBe(false);
    expect(matches(`${APP}/api/mcp`, { "content-length": "120" })).toBe(false);
  });
});

describe("the outsider namespace", () => {
  it("never mistakes a reserved segment for a token", () => {
    expect(isOutsideToken("a".repeat(22))).toBe(true);
    expect(isOutsideToken("A-_".repeat(14) + "x")).toBe(true);
    for (const n of [21, 23, 42, 44]) expect(isOutsideToken("a".repeat(n)), String(n)).toBe(false);
    for (const segment of RESERVED_SEGMENTS) expect(isOutsideToken(segment)).toBe(false);
    expect(isOutsideToken("a".repeat(21) + "/")).toBe(false);
  });

  it("strips the session cookie the app sets", () => {
    expect(MEMBER_SESSION_COOKIE).toBe(SESSION_COOKIE);
  });
});

// `/r/<token>/doc/<slug>` with a NUL in the slug reached the item lookup, and Postgres answered 500 ("invalid byte
// sequence for encoding UTF8: 0x00"). No address holds a control character: it is not found, before any lookup.
describe("a path with a control character", () => {
  it("is not found on either host, before any route reads it", () => {
    for (const [origin, rooms] of [[APP, null], [APP, ROOMS], [ROOMS, ROOMS]] as const)
      for (const path of ["/r/abcdefghijklmnopqrstuv/doc/c-notes%00", "/s/team%0A", "/p/pge_1%7f"]) {
        const res = routeRequest(ask(`${origin}${path}`), rooms);
        expect(res.status, `${origin}${path}`).toBe(404);
        expect(passed(res), path).toBe(false);
      }
    expect(passed(routeRequest(ask(`${APP}/s/team%20notes`), null))).toBe(true);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { signBody } from "@codefox/shared/contracts/hmac.ts";

/**
 * The console's signed probe, end to end: a real HMAC over a real request,
 * against the real database. The only thing stubbed is the environment.
 */

const SECRET = "m".repeat(32);
const PATH = "/api/admin/mirror";

/** Signed exactly as the console signs it: `${timestamp}.${pathWithQuery}`. */
function signedRequest(opts: { secret?: string; timestamp?: string } = {}): Request {
  const ts = opts.timestamp ?? Math.floor(Date.now() / 1000).toString();
  return new Request(`http://localhost:3000${PATH}`, {
    headers: {
      "x-codefox-timestamp": ts,
      "x-codefox-signature": signBody(`${ts}.${PATH}`, opts.secret ?? SECRET),
    },
  });
}

const load = async () => {
  vi.resetModules(); // env() and the feed's globalThis fold both cache
  return import("./route");
};

beforeEach(() => {
  delete (globalThis as Record<string, unknown>).__corsacAccess;
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
});

describe("GET /api/admin/mirror", () => {
  it("404s when no feed secret is configured — never an open user count", async () => {
    delete process.env.CODEFOX_AUTH_ORIGIN;
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    const { GET } = await load();
    const res = await GET(signedRequest());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_configured" });
  });

  it("401s a bad signature, a non-numeric timestamp, and one outside the window", async () => {
    const { GET } = await load();
    expect((await GET(signedRequest({ secret: "x".repeat(32) }))).status).toBe(401);
    expect((await GET(signedRequest({ timestamp: "not-a-number" }))).status).toBe(401);
    const stale = (Math.floor(Date.now() / 1000) - 400).toString();
    expect((await GET(signedRequest({ timestamp: stale }))).status).toBe(401);
  });

  it("answers the console's signed probe with the numbers it needs", async () => {
    const { GET } = await load();
    const res = await GET(signedRequest());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      app: "corsac",
      users: expect.any(Number),
      feedCursor: "0".repeat(20), // nothing folded yet
      enforcement: "shadow",
      // Corsac's own enforced role per local user id, for the console to show
      // beside its advisory word. Shape only — the fixture set varies.
      roles: expect.any(Object),
      // PEOPLE_MANAGED_BY unset: Corsac manages its own people.
      peopleManagedBy: "corsac",
      // What is configured, names and statuses only (contracts/config-state.ts).
      config: { items: expect.any(Array), links: expect.any(Array) },
      // What this process holds and how long it has been up (`mirrorProcess`), for Admin's dashboard.
      process: { memoryBytes: expect.any(Number), upSeconds: expect.any(Number) },
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signBody } from "@codefox/shared/contracts/hmac.ts";
import { provisionUser } from "@/lib/auth/service";
import { createDatabase, type Database } from "@/lib/db/client";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

/**
 * The console's signed probe, end to end — same contract Pampas and Corsac
 * answer, mirrored here for Culpeo. Only the environment is stubbed; the
 * signature, the request and the database are real.
 */

const SECRET = "m".repeat(32);
const PATH = "/api/admin/mirror";
const BASE_URL = "https://communications.example.test";

function signedRequest(opts: { secret?: string; timestamp?: string } = {}): Request {
  const ts = opts.timestamp ?? Math.floor(Date.now() / 1000).toString();
  return new Request(new URL(PATH, BASE_URL), {
    headers: {
      "x-codefox-timestamp": ts,
      "x-codefox-signature": signBody(`${ts}.${PATH}`, opts.secret ?? SECRET),
    },
  });
}

describe("GET /api/admin/mirror", () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    process.env.APP_SECRET = "a-communications-test-secret-long-enough";
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.BASE_URL = BASE_URL;
    process.env.ORG_NAME = "Test team";
    await prepareTestDatabase();
    ({ db, close } = createDatabase(TEST_DATABASE_URL));
  });
  beforeEach(async () => {
    // `lib/config.ts` memoises its parse on first call, which is right in production (the
    // environment is fixed at boot) and means a test changing env has to re-import to be
    // read. The cases below set the feed pairing per case, so each needs a fresh module
    // graph — without this they all read whatever the first case left cached.
    vi.resetModules();
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    delete process.env.CODEFOX_AUTH_ORIGIN;
    delete process.env.ACCESS_ENFORCEMENT;
    await resetTestDatabase();
  });
  afterAll(async () => {
    await close();
  });

  it("404s when no feed secret is configured — never an open user count", async () => {
    const { GET } = await import("@/app/api/admin/mirror/route");
    const res = await GET(signedRequest());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_configured" });
  });

  it("401s a bad signature, a non-numeric timestamp, and one outside the window", async () => {
    process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
    const { GET } = await import("@/app/api/admin/mirror/route");
    expect((await GET(signedRequest({ secret: "x".repeat(32) }))).status).toBe(401);
    expect((await GET(signedRequest({ timestamp: "not-a-number" }))).status).toBe(401);
    const stale = (Math.floor(Date.now() / 1000) - 400).toString();
    expect((await GET(signedRequest({ timestamp: stale }))).status).toBe(401);
  });

  // The secret alone authenticates this probe but is not the access-feed pairing: that
  // needs CODEFOX_AUTH_ORIGIN too, since there is nowhere to poll without it. An instance
  // in this state has no fold and no mode, and says so rather than inventing "off".
  it("answers the console's signed probe with the numbers it needs — feedCursor/enforcement null with no feed pairing", async () => {
    process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
    await provisionUser(db, { email: "staff@example.test", name: "Staff", password: "a-fixture-password", role: "admin" });
    const { GET } = await import("@/app/api/admin/mirror/route");
    const res = await GET(signedRequest());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      app: "communications",
      users: 1,
      feedCursor: null,
      enforcement: null,
      roles: expect.any(Object),
      peopleManagedBy: "culpeo",
      config: { items: expect.any(Array), links: expect.any(Array) },
      // What this process holds and how long it has been up (`mirrorProcess`), for Admin's dashboard.
      process: { memoryBytes: expect.any(Number), upSeconds: expect.any(Number) },
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("reports the fold's position and the mode it acts on once the feed is paired", async () => {
    process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
    process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.test";
    await provisionUser(db, { email: "staff@example.test", name: "Staff", password: "a-fixture-password", role: "admin" });
    const { GET } = await import("@/app/api/admin/mirror/route");
    const res = await GET(signedRequest());
    expect(res.status).toBe(200);
    // Nothing has been folded in this process, so the cursor is the start value rather
    // than null — "paired but has read nothing yet" is a different fact from "not paired",
    // and the console's Suite panel distinguishes them.
    expect(await res.json()).toMatchObject({
      app: "communications",
      users: 1,
      feedCursor: "0".repeat(20),
      enforcement: "shadow",
    });
  });

  // The console words its role column as following Admin only when the product says so (STAFF_MANAGED_BY).
  it("reports peopleManagedBy admin while Codefox Admin governs staff roles", async () => {
    process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
    process.env.CODEFOX_AUTH_ISSUER = "https://admin.example.test";
    process.env.STAFF_MANAGED_BY = "admin";
    try {
      const { GET } = await import("@/app/api/admin/mirror/route");
      const res = await GET(signedRequest());
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ app: "communications", peopleManagedBy: "admin" });
    } finally {
      delete process.env.CODEFOX_AUTH_ISSUER;
      delete process.env.STAFF_MANAGED_BY;
    }
  });
});

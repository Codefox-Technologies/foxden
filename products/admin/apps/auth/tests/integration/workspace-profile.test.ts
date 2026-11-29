import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

// Before any import parses env: the route resolves the caller's secret with `feedSecretFor`, and `env()` caches.
const FEED_SECRET = "corsac-feed-secret-integration-0123456789";
process.env.FEED_SECRET_CORSAC ??= FEED_SECRET;

/**
 * `GET /api/feed/workspace`, driven **through the shared reader** every product uses: its `fetchImpl` dispatches
 * straight into the route handler, so what passes is the production wire pairing (the signed path, the headers,
 * the feed-secret keying and the profile's shape).
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */
describe("GET /api/feed/workspace via the shared workspace profile reader", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let GET: typeof import("@/app/api/feed/workspace/route").GET;
  let reader: (secret: string, app?: "corsac" | "management") => import("@codefox/shared/contracts/workspace-profile.ts").WorkspaceProfileRuntime;

  let homeId: string;
  let createdHome = false;
  let before: { name: string; domain: string | null };
  const domain = `${newId("x").slice(2).toLowerCase()}.example.test`;

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    ({ GET } = await import("@/app/api/feed/workspace/route"));
    const { createWorkspaceProfileRuntime } = await import("@codefox/shared/contracts/workspace-profile.ts");

    const [home] = await db.select().from(schema.orgs).where(eq(schema.orgs.kind, "home"));
    if (home) {
      homeId = home.id;
      before = { name: home.name, domain: home.domain };
    } else {
      homeId = newId("org");
      createdHome = true;
      before = { name: "Codefox", domain: null };
      await db.insert(schema.orgs).values({ id: homeId, name: "Codefox", kind: "home" });
    }
    await db.update(schema.orgs).set({ name: "  Northstar   Studio ", domain }).where(eq(schema.orgs.id, homeId));

    reader = (secret, app = "corsac") =>
      createWorkspaceProfileRuntime({
        app,
        config: () => ({ origin: "http://admin.test", secret }),
        logger: { warn: () => {} },
        fetchImpl: async (input, init) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          return GET(new Request(url, init));
        },
      });
  });

  afterAll(async () => {
    if (createdHome) await db.delete(schema.orgs).where(eq(schema.orgs.id, homeId));
    else await db.update(schema.orgs).set(before).where(eq(schema.orgs.id, homeId));
  });

  it("answers the home organization's name and domain to an installed product", async () => {
    expect(await reader(process.env.FEED_SECRET_CORSAC ?? FEED_SECRET).current()).toMatchObject({ v: 1, name: "Northstar Studio", domain });
  });

  it("answers a rename on the next read", async () => {
    const runtime = reader(process.env.FEED_SECRET_CORSAC ?? FEED_SECRET);
    await runtime.current();
    await db.update(schema.orgs).set({ name: "Northstar Group" }).where(eq(schema.orgs.id, homeId));
    await runtime.refreshNow();
    expect((await runtime.current())?.name).toBe("Northstar Group");
  });

  it("answers nothing to a wrong secret (attack: reading a company's name without being one of its products)", async () => {
    expect(await reader("not-the-feed-secret-0123456789abcdef").current()).toBeNull();
  });

  it("refuses, with the code, every request that is not a product's own", async () => {
    const { signBody, SIGNATURE_HEADER } = await import("@codefox/shared/contracts/hmac.ts");
    const { feedSigningPayload, TIMESTAMP_HEADER } = await import("@codefox/shared/contracts/feed-client.ts");
    const secret = process.env.FEED_SECRET_CORSAC ?? FEED_SECRET;
    const now = Math.floor(Date.now() / 1000);
    const ask = async (path: string, options: { timestamp?: string; signedPath?: string; headers?: boolean } = {}) => {
      const timestamp = options.timestamp ?? String(now);
      const headers: Record<string, string> = options.headers === false ? {} : { [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: signBody(feedSigningPayload(timestamp, options.signedPath ?? path), secret) };
      const response = await GET(new Request(`http://admin.test${path}`, { headers }));
      return { status: response.status, code: ((await response.json()) as { error?: string }).error, cache: response.headers.get("cache-control") };
    };
    const path = "/api/feed/workspace?app=corsac";

    expect(await ask(path)).toMatchObject({ status: 200 });
    expect(await ask("/api/feed/workspace")).toMatchObject({ status: 400, code: "unknown_app" });
    expect(await ask("/api/feed/workspace?app=nope")).toMatchObject({ status: 400, code: "unknown_app" });
    // The console reads its own tables and holds no feed secret, so nobody can ask as it.
    expect(await ask("/api/feed/workspace?app=management")).toMatchObject({ status: 403, code: "no_feed_secret" });
    expect(await ask(path, { headers: false })).toMatchObject({ status: 401, code: "bad_timestamp", cache: "no-store" });
    // Attack: a captured request replayed after the window.
    expect(await ask(path, { timestamp: String(now - 3600) })).toMatchObject({ status: 401, code: "stale_request" });
    // Attack: Corsac's signature for another path, or presented as another product.
    expect(await ask(path, { signedPath: "/api/feed/access-changes?app=corsac" })).toMatchObject({ status: 401, code: "bad_signature" });
    expect(await ask("/api/feed/workspace?app=pampas", { signedPath: path })).toMatchObject({ status: expect.any(Number), code: expect.stringMatching(/bad_signature|no_feed_secret/) });
  });
});

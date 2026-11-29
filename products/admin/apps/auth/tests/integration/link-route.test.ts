import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

// Before any import parses env: the route resolves the caller's secret with
// `feedSecretFor("pampas")`, and `env()` caches on first read.
const FEED_SECRET = "pampas-feed-secret-integration-0123456789";
process.env.FEED_SECRET_PAMPAS ??= FEED_SECRET;

/**
 * `POST /api/link`, driven **through the shared consumer client** — its
 * `fetchImpl` dispatches straight into the route handler, so what passes is
 * the production wire pairing: `reportLink`'s body shape, the timestamped-HMAC
 * headers, and the feed-secret keying (the delegated flow's caller holds an
 * identityId, not a provider subject, so the legacy `/api/apps/link` cannot
 * serve it — this route is the follow-up the cutover spec named).
 *
 * Requires migrations already applied to TEST_DATABASE_URL:
 *   DATABASE_URL=$TEST_DATABASE_URL node scripts/db-migrate.mjs
 */
describe("POST /api/link via the shared client's reportLink", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let inArray: typeof import("drizzle-orm").inArray;
  let client: import("@codefox/shared/assertions/types.ts").AssertionClient;
  let badSecretClient: import("@codefox/shared/assertions/types.ts").AssertionClient;

  const createdOrgIds: string[] = [];
  const createdIdentityIds: string[] = [];
  let identityId: string;

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq, inArray } = await import("drizzle-orm"));
    const { grantApp } = await import("@/modules/grants/service");

    const [home] = await db
      .select({ id: schema.orgs.id })
      .from(schema.orgs)
      .where(eq(schema.orgs.kind, "home"));
    let orgId = home?.id;
    if (!orgId) {
      orgId = newId("org");
      createdOrgIds.push(orgId);
      await db.insert(schema.orgs).values({ id: orgId, name: "Codefox", kind: "home" });
    }

    identityId = newId("idn");
    createdIdentityIds.push(identityId);
    await db.insert(schema.identities).values({
      id: identityId,
      email: `${identityId}@test.local`,
      name: "Link Pilot",
      orgId,
    });
    await grantApp(db, { identityId, app: "pampas", role: "member", actorIdentityId: null });

    const { createAssertionClient } = await import("@codefox/shared/assertions/index.ts");
    const { POST } = await import("@/app/api/link/route");
    const build = (linkSecret: string) =>
      createAssertionClient({
        issuer: "http://admin.test",
        appId: "pampas",
        linkSecret,
        fetchImpl: async (input, init) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          return POST(new Request(url, init));
        },
      });
    client = build(process.env.FEED_SECRET_PAMPAS ?? FEED_SECRET);
    badSecretClient = build("not-the-feed-secret-0123456789abcdef");
  });

  afterAll(async () => {
    if (createdIdentityIds.length) {
      await db.delete(schema.identities).where(inArray(schema.identities.id, createdIdentityIds));
    }
    if (createdOrgIds.length) {
      await db.delete(schema.orgs).where(inArray(schema.orgs.id, createdOrgIds));
    }
  });

  it("writes the app_identities row, idempotently, and refuses a conflicting relink", async () => {
    const externalUserId = `usr_${newId("x").slice(2)}`;
    expect(await client.reportLink({ identityId, externalUserId })).toEqual({ ok: true });

    const [row] = await db
      .select({ externalUserId: schema.appIdentities.externalUserId })
      .from(schema.appIdentities)
      .where(eq(schema.appIdentities.identityId, identityId));
    expect(row?.externalUserId).toBe(externalUserId);

    expect(await client.reportLink({ identityId, externalUserId })).toEqual({ ok: true });
    const relink = await client.reportLink({ identityId, externalUserId: "usr_other" });
    expect(relink.ok).toBe(false);
  });

  it("a wrong feed secret is a bad signature, not a link", async () => {
    const result = await badSecretClient.reportLink({
      identityId,
      externalUserId: "usr_forged",
    });
    expect(result.ok).toBe(false);
    const rows = await db
      .select({ id: schema.appIdentities.id })
      .from(schema.appIdentities)
      .where(eq(schema.appIdentities.externalUserId, "usr_forged"));
    expect(rows).toHaveLength(0);
  });

  it("an unknown identity answers a distinct code instead of an FK violation", async () => {
    const result = await client.reportLink({
      identityId: "idn_never_existed",
      externalUserId: "usr_whatever",
    });
    expect(result.ok).toBe(false);
  });
});

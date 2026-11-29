import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * `beginUsage`/`finishUsage` against real Postgres — the behaviors the unit
 * suite (`src/modules/llm/usage.test.ts`) cannot prove with a stubbed query
 * builder: the database actually rejecting a replayed `request_id`, and a
 * forced `finishUsage` failure genuinely not propagating.
 *
 * Requires migrations already applied to TEST_DATABASE_URL:
 *   DATABASE_URL=$TEST_DATABASE_URL node scripts/db-migrate.mjs
 */

describe("usage.ts against a real database", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let usageModule: typeof import("@/modules/llm/usage");

  const createdOrgIds: string[] = [];
  const createdIdentityIds: string[] = [];
  const createdUsageIds: string[] = [];

  async function createOrg() {
    const id = newId("org");
    createdOrgIds.push(id);
    await db.insert(schema.orgs).values({ id, name: `Org ${id}`, kind: "client" });
    return id;
  }

  async function createIdentity(orgId: string) {
    const id = newId("idn");
    createdIdentityIds.push(id);
    await db.insert(schema.identities).values({ id, email: `${id}@test.local`, orgId });
    return id;
  }

  async function linkAppIdentity(identityId: string, app: "recall" | "fennec", externalUserId: string) {
    await db.insert(schema.appIdentities).values({
      id: newId("api"),
      identityId,
      app,
      externalUserId,
    });
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    usageModule = await import("@/modules/llm/usage");
  });

  afterAll(async () => {
    for (const id of createdUsageIds) {
      await db.delete(schema.llmUsage).where(eq(schema.llmUsage.id, id));
    }
    for (const id of createdIdentityIds) {
      await db.delete(schema.identities).where(eq(schema.identities.id, id));
    }
    for (const id of createdOrgIds) {
      await db.delete(schema.orgs).where(eq(schema.orgs.id, id));
    }
    await sql.end();
  });

  it("keeps the person a product's caller resolves to, and Admin's own calls name the identity (migration 0049)", async () => {
    const org = await createOrg();
    const person = await createIdentity(org);
    const external = `usr_${newId("u")}`;
    await linkAppIdentity(person, "fennec", external);

    const viaProduct = await usageModule.beginUsage(db, { app: "fennec", tier: "fast", model: "claude-haiku-4-5", externalUserId: external, requestId: `req_${newId("r")}` });
    const viaAdmin = await usageModule.beginUsage(db, { app: "management", tier: "best", model: "claude-haiku-4-5", externalUserId: person, requestId: `req_${newId("r")}` });
    // An identity id is not a product's user id: through Fennec it names nobody.
    const wrongDoor = await usageModule.beginUsage(db, { app: "fennec", tier: "fast", model: "claude-haiku-4-5", externalUserId: person, requestId: `req_${newId("r")}` });
    createdUsageIds.push(viaProduct.id, viaAdmin.id, wrongDoor.id);

    const rows = await db
      .select({ id: schema.llmUsage.id, identityId: schema.llmUsage.identityId, orgId: schema.llmUsage.orgId, attribution: schema.llmUsage.attribution })
      .from(schema.llmUsage)
      .where((await import("drizzle-orm")).inArray(schema.llmUsage.id, [viaProduct.id, viaAdmin.id, wrongDoor.id]));
    const by = new Map(rows.map((row) => [row.id, row]));
    expect(by.get(viaProduct.id)).toMatchObject({ identityId: person, orgId: org, attribution: "resolved" });
    expect(by.get(viaAdmin.id)).toMatchObject({ identityId: person, orgId: org, attribution: "resolved" });
    expect(by.get(wrongDoor.id)).toMatchObject({ identityId: null, orgId: null, attribution: "unresolved" });

    const queries = await import("@/modules/llm/queries");
    const mine = await queries.usageTotals(db, { identityId: person });
    expect(mine.calls).toBe(2);
    expect((await queries.usageByApp(db, { identityId: person })).map((row) => row.app).sort()).toEqual(["fennec", "management"]);
  });

  it("meters a classify call under tier 'decide' at Jev's input-only rate (migration 0023)", async () => {
    const handle = await usageModule.beginUsage(db, {
      app: "recall",
      tier: "decide",
      model: "jev-1.13.0",
      externalUserId: null,
      requestId: `req_${newId("r")}`,
    });
    createdUsageIds.push(handle.id);
    await usageModule.finishUsage(db, handle, "jev-1.13.0", {
      status: "succeeded",
      usage: { inputTokens: 1_000_000, outputTokens: 12, cacheWriteTokens: 0, cacheReadTokens: 0 },
    });

    const [row] = await db.select().from(schema.llmUsage).where(eq(schema.llmUsage.id, handle.id));
    expect(row?.tier).toBe("decide");
    expect(row?.status).toBe("succeeded");
    expect(row?.costMicroUsd).toBe(42_000);
    expect(row?.outputRateMicroUsdPerMtok).toBe(0);
  });

  it("meters a transcription under tier 'transcribe' by audio length, Groq's 10 s floor applied (migration 0029)", async () => {
    const meter = async (audioMs: number) => {
      const handle = await usageModule.beginUsage(db, {
        app: "cape",
        tier: "transcribe",
        model: "whisper-large-v3-turbo",
        externalUserId: null,
        requestId: `req_${newId("r")}`,
      });
      createdUsageIds.push(handle.id);
      await usageModule.finishUsage(db, handle, "whisper-large-v3-turbo", { status: "succeeded", audioMs });
      const [row] = await db.select().from(schema.llmUsage).where(eq(schema.llmUsage.id, handle.id));
      return row;
    };

    const hour = await meter(3_600_000);
    expect(hour?.tier).toBe("transcribe");
    expect(hour?.status).toBe("succeeded");
    expect([hour?.audioMs, hour?.audioRateMicroUsdPerHour, hour?.costMicroUsd]).toEqual([3_600_000, 40_000, 40_000]);
    expect([hour?.inputTokens, hour?.outputTokens, hour?.inputRateMicroUsdPerMtok]).toEqual([0, 0, null]);

    const short = await meter(2_000);
    expect([short?.audioMs, short?.costMicroUsd]).toEqual([10_000, 111]);
  });

  it("meters a speech request under tier 'speak' by characters (migration 0030)", async () => {
    const handle = await usageModule.beginUsage(db, {
      app: "cape",
      tier: "speak",
      model: "canopylabs/orpheus-v1-english",
      externalUserId: null,
      requestId: `req_${newId("r")}`,
    });
    createdUsageIds.push(handle.id);
    await usageModule.finishUsage(db, handle, "canopylabs/orpheus-v1-english", { status: "succeeded", speechChars: 200 });
    const [row] = await db.select().from(schema.llmUsage).where(eq(schema.llmUsage.id, handle.id));
    expect(row?.tier).toBe("speak");
    expect(row?.status).toBe("succeeded");
    expect([row?.speechChars, row?.speechRateMicroUsdPerMillionChars, row?.costMicroUsd]).toEqual([200, 22_000_000, 4_400]);
    expect([row?.audioMs, row?.inputTokens, row?.inputRateMicroUsdPerMtok]).toEqual([null, 0, null]);
  });

  it("meters an embed request under tier 'embed' by input tokens (migration 0039)", async () => {
    const handle = await usageModule.beginUsage(db, {
      app: "library",
      tier: "embed",
      model: "text-embedding-3-small",
      externalUserId: null,
      requestId: `req_${newId("r")}`,
    });
    createdUsageIds.push(handle.id);
    await usageModule.finishUsage(db, handle, "text-embedding-3-small", { status: "succeeded", embedTokens: 1_000_000 });
    const [row] = await db.select().from(schema.llmUsage).where(eq(schema.llmUsage.id, handle.id));
    expect(row?.tier).toBe("embed");
    expect(row?.status).toBe("succeeded");
    expect([row?.inputTokens, row?.inputRateMicroUsdPerMtok, row?.costMicroUsd]).toEqual([1_000_000, 20_000, 20_000]);
    expect([row?.outputTokens, row?.audioMs, row?.speechChars]).toEqual([0, null, null]);
  });

  it("resolves org attribution through app_identities and records a 'resolved' row", async () => {
    const orgId = await createOrg();
    const identityId = await createIdentity(orgId);
    const externalUserId = `usr_${newId("x")}`;
    await linkAppIdentity(identityId, "recall", externalUserId);

    const handle = await usageModule.beginUsage(db, {
      app: "recall",
      tier: "fast",
      model: "claude-haiku-4-5",
      externalUserId,
      requestId: `req_${newId("r")}`,
    });
    createdUsageIds.push(handle.id);

    const rows = await db
      .select({ orgId: schema.llmUsage.orgId, attribution: schema.llmUsage.attribution, status: schema.llmUsage.status })
      .from(schema.llmUsage)
      .where(eq(schema.llmUsage.id, handle.id));
    expect(rows[0]?.orgId).toBe(orgId);
    expect(rows[0]?.attribution).toBe("resolved");
    expect(rows[0]?.status).toBe("started");
  });

  it("logs org_id=NULL, attribution='unresolved' and still proceeds when attribution cannot be resolved", async () => {
    const handle = await usageModule.beginUsage(db, {
      app: "fennec",
      tier: "best",
      model: "claude-sonnet-5",
      externalUserId: `usr_${newId("nomatch")}`, // no app_identities row for this id
      requestId: `req_${newId("r")}`,
    });
    createdUsageIds.push(handle.id);

    const rows = await db
      .select({ orgId: schema.llmUsage.orgId, attribution: schema.llmUsage.attribution })
      .from(schema.llmUsage)
      .where(eq(schema.llmUsage.id, handle.id));
    expect(rows[0]?.orgId).toBeNull();
    expect(rows[0]?.attribution).toBe("unresolved");

    // Visible via a LEFT join, not dropped — the shape usageByOrg (A8) reads.
    const leftJoined = await db
      .select({ id: schema.llmUsage.id, orgName: schema.orgs.name })
      .from(schema.llmUsage)
      .leftJoin(schema.orgs, eq(schema.llmUsage.orgId, schema.orgs.id))
      .where(eq(schema.llmUsage.id, handle.id));
    expect(leftJoined).toHaveLength(1);
    expect(leftJoined[0]?.orgName).toBeNull();
  });

  it("rejects a duplicate request_id at the database layer (attack: client-side retry double-billing)", async () => {
    const requestId = `req_${newId("dup")}`;
    const first = await usageModule.beginUsage(db, {
      app: "recall",
      tier: "fast",
      model: "claude-haiku-4-5",
      externalUserId: null,
      requestId,
    });
    createdUsageIds.push(first.id);

    await expect(
      usageModule.beginUsage(db, {
        app: "recall",
        tier: "fast",
        model: "claude-haiku-4-5",
        externalUserId: null,
        requestId, // same request_id — a legitimate retry, or a replay
      }),
    ).rejects.toBeInstanceOf(usageModule.DuplicateUsageRequestError);

    // Only the first row landed.
    const rows = await db
      .select({ id: schema.llmUsage.id })
      .from(schema.llmUsage)
      .where(eq(schema.llmUsage.requestId, requestId));
    expect(rows).toHaveLength(1);
  });

  it("does NOT collide across apps on the same request_id (attack: cross-app request_id DoS)", async () => {
    // Arctic and Fennec generate request ids independently, with no
    // coordination — a global unique index would let one app's traffic (or a
    // malicious caller behind one app's credential) pre-register an id and
    // deny the other app's future call carrying the same id. The uniqueness
    // must be scoped to (app, request_id), not request_id alone.
    const requestId = `req_${newId("crossapp")}`;

    const recallHandle = await usageModule.beginUsage(db, {
      app: "recall",
      tier: "fast",
      model: "claude-haiku-4-5",
      externalUserId: null,
      requestId,
    });
    createdUsageIds.push(recallHandle.id);

    const fennecHandle = await usageModule.beginUsage(db, {
      app: "fennec",
      tier: "fast",
      model: "claude-haiku-4-5",
      externalUserId: null,
      requestId, // same request_id, different app — must be allowed
    });
    createdUsageIds.push(fennecHandle.id);

    expect(fennecHandle.id).not.toBe(recallHandle.id);

    const rows = await db
      .select({ app: schema.llmUsage.app })
      .from(schema.llmUsage)
      .where(eq(schema.llmUsage.requestId, requestId));
    expect(rows.map((r) => r.app).sort()).toEqual(["fennec", "recall"]);

    // Same app, same request_id must still collide — the per-app guarantee
    // this migration exists to preserve.
    await expect(
      usageModule.beginUsage(db, {
        app: "recall",
        tier: "fast",
        model: "claude-haiku-4-5",
        externalUserId: null,
        requestId,
      }),
    ).rejects.toBeInstanceOf(usageModule.DuplicateUsageRequestError);
  });

  it("finishUsage writes the succeeded status, tokens, and priced cost", async () => {
    const handle = await usageModule.beginUsage(db, {
      app: "recall",
      tier: "best",
      model: "claude-sonnet-5",
      externalUserId: null,
      requestId: `req_${newId("finish")}`,
    });
    createdUsageIds.push(handle.id);

    await usageModule.finishUsage(db, handle, "claude-sonnet-5", {
      status: "succeeded",
      usage: { inputTokens: 100, outputTokens: 50, cacheWriteTokens: 0, cacheReadTokens: 0 },
    });

    const rows = await db
      .select({
        status: schema.llmUsage.status,
        costMicroUsd: schema.llmUsage.costMicroUsd,
        finishedAt: schema.llmUsage.finishedAt,
      })
      .from(schema.llmUsage)
      .where(eq(schema.llmUsage.id, handle.id));
    expect(rows[0]?.status).toBe("succeeded");
    expect(rows[0]?.costMicroUsd).toBeGreaterThan(0);
    expect(rows[0]?.finishedAt).not.toBeNull();
  });

  it("finishUsage against a row-that-doesn't-exist still resolves rather than throwing", async () => {
    // The DB-real half of "best-effort": an UPDATE matching zero rows is not
    // a driver error, so this proves the module does not need one to behave
    // — the forced-*error*-path half (a rejected write) is covered by the
    // unit suite's stubbed db, which can actually make the driver throw.
    await expect(
      usageModule.finishUsage(db, { id: "llu_does_not_exist" }, "claude-haiku-4-5", {
        status: "succeeded",
        usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 },
      }),
    ).resolves.toBeUndefined();
  });
});

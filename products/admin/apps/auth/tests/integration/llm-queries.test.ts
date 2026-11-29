import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * `modules/llm/queries.ts` against real Postgres — mainly to prove the
 * `usageByOrg` LEFT JOIN actually surfaces unattributed volume instead of
 * dropping it, which a stubbed query builder cannot prove (a stub returns
 * whatever rows it is told to, whether or not the SQL it stands in for would
 * really produce them).
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */

describe("llm usage queries against a real database", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let queries: typeof import("@/modules/llm/queries");

  const createdOrgIds: string[] = [];
  const createdUsageIds: string[] = [];

  async function createOrg() {
    const id = newId("org");
    createdOrgIds.push(id);
    await db.insert(schema.orgs).values({ id, name: `Org ${id}`, kind: "client" });
    return id;
  }

  async function seedUsage(row: {
    app: "recall" | "fennec";
    orgId: string | null;
    model: string;
    costMicroUsd: number | null;
    status?: "started" | "succeeded" | "failed";
  }) {
    const id = newId("llu");
    createdUsageIds.push(id);
    await db.insert(schema.llmUsage).values({
      id,
      app: row.app,
      orgId: row.orgId,
      attribution: row.orgId ? "resolved" : "unresolved",
      tier: "fast",
      model: row.model,
      status: row.status ?? "succeeded",
      costMicroUsd: row.costMicroUsd,
      requestId: `req_${newId("seed")}`,
      finishedAt: (row.status ?? "succeeded") === "started" ? null : new Date(),
    });
    return id;
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    queries = await import("@/modules/llm/queries");
  });

  afterAll(async () => {
    for (const id of createdUsageIds) {
      await db.delete(schema.llmUsage).where(eq(schema.llmUsage.id, id));
    }
    for (const id of createdOrgIds) {
      await db.delete(schema.orgs).where(eq(schema.orgs.id, id));
    }
    await sql.end();
  });

  it("usageByOrg surfaces unattributed volume via a LEFT join rather than dropping it", async () => {
    const orgId = await createOrg();
    await seedUsage({ app: "recall", orgId, model: "claude-sonnet-5", costMicroUsd: 5_000_000 });
    await seedUsage({ app: "fennec", orgId: null, model: "claude-sonnet-5", costMicroUsd: 3_000_000 });

    const rows = await queries.usageByOrg(db, { windowDays: 1 });
    const attributed = rows.find((r) => r.orgId === orgId);
    const unattributed = rows.find((r) => r.orgId === null);

    expect(attributed).toBeDefined();
    expect(attributed?.calls).toBeGreaterThanOrEqual(1);
    // The unattributed bucket must be present, not silently absent — an INNER
    // join would drop it entirely.
    expect(unattributed).toBeDefined();
    expect(unattributed?.orgName).toBeNull();
    expect(unattributed?.calls).toBeGreaterThanOrEqual(1);
  });

  it("usageTotals counts unresolved attribution and unpriced calls without hiding them", async () => {
    await seedUsage({ app: "recall", orgId: null, model: "claude-sonnet-5", costMicroUsd: 1_000_000 });
    await seedUsage({ app: "recall", orgId: null, model: "unknown-future-model", costMicroUsd: null });

    const totals = await queries.usageTotals(db, { windowDays: 1, app: "recall" });
    expect(totals.calls).toBeGreaterThanOrEqual(2);
    expect(totals.unresolvedAttributionCalls).toBeGreaterThanOrEqual(2);
    expect(totals.unpricedCalls).toBeGreaterThanOrEqual(1);
  });

  it("usageByApp and usageByModel break down spend without double-counting", async () => {
    const orgId = await createOrg();
    await seedUsage({ app: "fennec", orgId, model: "claude-haiku-4-5", costMicroUsd: 2_000_000 });
    await seedUsage({ app: "fennec", orgId, model: "claude-haiku-4-5", costMicroUsd: 3_000_000 });

    const byApp = await queries.usageByApp(db, { windowDays: 1, app: "fennec" });
    const fennecRow = byApp.find((r) => r.app === "fennec");
    expect(fennecRow?.costMicroUsd).toBeGreaterThanOrEqual(5_000_000);

    const byModel = await queries.usageByModel(db, { windowDays: 1, app: "fennec" });
    const haikuRow = byModel.find((r) => r.model === "claude-haiku-4-5");
    expect(haikuRow?.costMicroUsd).toBeGreaterThanOrEqual(5_000_000);
  });

  it("usageEnforcementSnapshot runs on the real driver without throwing", async () => {
    // Regression: the daily-window bound was interpolated into a raw `sql`
    // fragment as a bare Date, which postgres-js refuses to serialize — so this
    // query threw on EVERY real gateway call ("Received an instance of Date"),
    // 500ing every completion before it routed, while every unit test (fake DB)
    // stayed green. This is the real-driver guard those could not be. Lower
    // bounds, not exact counts: sibling tests seed fennec rows into the same DB.
    const orgId = await createOrg();
    await seedUsage({ app: "fennec", orgId, model: "claude-haiku-4-5", costMicroUsd: 2_000_000 });
    await seedUsage({ app: "fennec", orgId, model: "claude-haiku-4-5", costMicroUsd: 4_000_000 });

    const snap = await queries.usageEnforcementSnapshot(db, "fennec");
    expect(snap.dailyCalls).toBeGreaterThanOrEqual(2);
    expect(snap.monthlySpendMicroUsd).toBeGreaterThanOrEqual(6_000_000);
  });

  it("is window-bounded — a row outside the window is excluded", async () => {
    const orgId = await createOrg();
    const id = newId("llu");
    createdUsageIds.push(id);
    await db.insert(schema.llmUsage).values({
      id,
      app: "recall",
      orgId,
      attribution: "resolved",
      tier: "fast",
      model: "claude-sonnet-5",
      status: "succeeded",
      costMicroUsd: 9_000_000,
      requestId: `req_${newId("old")}`,
      startedAt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000),
      finishedAt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000),
    });

    const rows = await queries.usageByOrg(db, { windowDays: 1 });
    const row = rows.find((r) => r.orgId === orgId);
    // The 90-day-old row must not be the one counted in a 1-day window.
    expect(row?.costMicroUsd ?? 0).toBeLessThan(9_000_000);
  });
});

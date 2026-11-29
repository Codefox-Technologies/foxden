import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { SetupProduct } from "@/modules/setup/service";
import type { SuiteReadinessRow } from "@/modules/llm/readiness";

// The bell's watcher, as a live server runs it: a product that stops answering is told once, its return is told
// once, and a fresh install's first look tells nobody. On build 206 every look read "never seen" and told nothing.
describe("the bell's watcher", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let watch: typeof import("@/modules/notifications/watch");
  const orgId = newId("org");
  const ownerId = newId("idn");
  const keys = ["health:pampas", "ai:pampas"];

  const pampas = (mirror: SetupProduct["mirror"]): SetupProduct => ({
    app: "pampas",
    name: "Pampas",
    unavailable: mirror === "ok" ? null : "Pampas did not answer",
    mirror,
    lines: [],
  });
  const pampasAi = (status: "ready" | "blocked"): SuiteReadinessRow => ({
    app: "pampas",
    uses: [],
    status,
    checks: status === "blocked" ? [{ severity: "blocked", problem: "Reached its daily limit", fix: "Raise it" }] : [],
  });
  const bell = async () =>
    (await db.select().from(schema.notifications).where(eq(schema.notifications.userId, ownerId))).sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
    );

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    watch = await import("@/modules/notifications/watch");
    await db.insert(schema.orgs).values({ id: orgId, name: "Watch test", kind: "client" });
    await db.insert(schema.identities).values({ id: ownerId, email: `watch-${randomUUID()}@watch-test.invalid`, orgId });
    await db.insert(schema.appGrants).values({ id: newId("grt"), identityId: ownerId, app: "management", role: "owner" });
  });

  beforeEach(async () => {
    await db.delete(schema.notificationWatch).where(inArray(schema.notificationWatch.key, keys));
    await db.delete(schema.notifications).where(eq(schema.notifications.userId, ownerId));
  });

  afterAll(async () => {
    await db.delete(schema.notificationWatch).where(inArray(schema.notificationWatch.key, keys));
    await db.delete(schema.identities).where(eq(schema.identities.id, ownerId));
    await db.delete(schema.orgs).where(eq(schema.orgs.id, orgId));
    await sql.end();
  });

  it("tells nothing on the first look, once when a product stops answering, and once when it is back", async () => {
    await watch.checkSuiteHealth(db, async () => [pampas("ok")]);
    expect(await bell()).toHaveLength(0);

    await watch.checkSuiteHealth(db, async () => [pampas("unreachable")]);
    await watch.checkSuiteHealth(db, async () => [pampas("unreachable")]);
    let rows = await bell();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "product.unreachable", topic: "health" });
    expect(rows[0]!.title).toContain("Pampas");
    expect(rows[0]!.body).toContain("Restart");

    await watch.checkSuiteHealth(db, async () => [pampas("ok")]);
    await watch.checkSuiteHealth(db, async () => [pampas("ok")]);
    rows = await bell();
    expect(rows.map((r) => r.kind)).toEqual(["product.unreachable", "product.answering"]);
    expect(rows[1]!.title).toContain("Pampas");
  });

  it("tells nothing when the first look finds a product already down", async () => {
    await watch.checkSuiteHealth(db, async () => [pampas("unreachable")]);
    expect(await bell()).toHaveLength(0);
  });

  it("tells once when a product's AI calls start being refused over its limit", async () => {
    await watch.checkAiGateway(db, async () => [pampasAi("ready")]);
    await watch.checkAiGateway(db, async () => [pampasAi("blocked")]);
    await watch.checkAiGateway(db, async () => [pampasAi("blocked")]);
    const rows = await bell();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "ai.refusing", topic: "ai" });
    expect(rows[0]!.title).toContain("Pampas");
    const watched = await db
      .select()
      .from(schema.notificationWatch)
      .where(and(eq(schema.notificationWatch.key, "ai:pampas")));
    expect(watched[0]?.state).toBe("blocked");
  });
});

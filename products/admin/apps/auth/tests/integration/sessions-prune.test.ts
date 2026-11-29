import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { newId } from "@/common/ids";

// The console's expired sessions go on the router's hourly tick, and only the expired ones.
describe("expired console sessions", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let sessions: typeof import("@/modules/sessions/service");
  const orgId = newId("org");
  const identityId = newId("idn");
  const expiredId = newId("ses");
  const liveId = newId("ses");

  const left = async () =>
    (
      await db
        .select({ id: schema.authSessions.id })
        .from(schema.authSessions)
        .where(inArray(schema.authSessions.id, [expiredId, liveId]))
    )
      .map((r) => r.id)
      .sort();

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    sessions = await import("@/modules/sessions/service");
    await db.insert(schema.orgs).values({ id: orgId, name: "Prune test", kind: "client" });
    await db
      .insert(schema.identities)
      .values({ id: identityId, email: `prune-${randomUUID()}@prune-test.invalid`, orgId });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await db.delete(schema.identities).where(eq(schema.identities.id, identityId));
    await db.delete(schema.orgs).where(eq(schema.orgs.id, orgId));
    await sql.end();
  });

  async function seed() {
    await db.delete(schema.authSessions).where(inArray(schema.authSessions.id, [expiredId, liveId]));
    await db.insert(schema.authSessions).values([
      { id: expiredId, identityId, tokenHash: `h-${expiredId}`, expiresAt: new Date(Date.now() - 60_000) },
      { id: liveId, identityId, tokenHash: `h-${liveId}`, expiresAt: new Date(Date.now() + 3_600_000) },
    ]);
  }

  it("drops the expired row, keeps the live one, and a second run changes nothing", async () => {
    await seed();
    await sessions.pruneExpiredSessions(db);
    expect(await left()).toEqual([liveId]);
    await sessions.pruneExpiredSessions(db);
    expect(await left()).toEqual([liveId]);
  });

  it("the suite event router's hourly tick runs it", async () => {
    await seed();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { startSuiteEventRouter } = await import("@/modules/suite-events/router");
    const stop = startSuiteEventRouter();
    try {
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      vi.useRealTimers();
      await vi.waitFor(async () => expect(await left()).toEqual([liveId]), { timeout: 5_000 });
    } finally {
      stop();
    }
  });
});

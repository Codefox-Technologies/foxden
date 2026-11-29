import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { OUTBOX_RETRY, retryDelayMs, type RetryPolicy } from "../src/jobs/retry.ts";
import { retryAtSql, retryDelayMsSql } from "../src/jobs/retry-sql.ts";
import { assertIntegrationDatabase } from "../src/testing/db-guard.ts";

/**
 * `retry-sql.ts` and `retry.ts` are one formula written twice; this holds the
 * SQL to the JS against a real Postgres. Read-only (SELECTs of expressions, no
 * table), but it still wants the disposable `TEST_DATABASE_URL` the other
 * integration tests use.
 */
const rawUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!rawUrl)("retry policy in SQL", () => {
  const client = rawUrl
    ? postgres(assertIntegrationDatabase({ NODE_ENV: "test", TEST_DATABASE_URL: rawUrl, CI: process.env.CI }), { max: 1 })
    : (null as unknown as postgres.Sql);
  const db = rawUrl ? drizzle(client) : null;
  afterAll(async () => {
    await client?.end();
  });

  async function ms(policy: RetryPolicy, attempts: number, retryAfterMs?: number): Promise<number> {
    const rows = await db!.execute<{ ms: number }>(
      sql`SELECT (${retryDelayMsSql(policy, sql`${attempts}::int`, { retryAfterMs })})::float8 AS ms`,
    );
    return Number(rows[0]!.ms);
  }

  const policies: Record<string, RetryPolicy> = {
    outbox: OUTBOX_RETRY,
    quadratic: { baseMs: 60_000, growth: "quadratic", capMs: 3_600_000 },
    projector: { baseMs: 2_000, capMs: 15 * 60_000 },
    retryAfter: { baseMs: 1_000, capMs: 300_000, honourRetryAfter: true },
  };

  for (const [name, policy] of Object.entries(policies)) {
    it(`matches retryDelayMs for ${name}`, async () => {
      for (const n of [0, 1, 2, 3, 5, 8, 20, 60]) {
        expect(await ms(policy, n), `attempt ${n}`).toBeCloseTo(retryDelayMs(policy, n), 3);
      }
    });
  }

  it("honours Retry-After exactly as the JS does", async () => {
    expect(await ms(policies.retryAfter!, 1, 45_000)).toBe(45_000);
    expect(await ms(policies.retryAfter!, 1, 900_000)).toBe(900_000);
    expect(await ms(policies.outbox!, 1, 900_000)).toBe(120_000);
  });

  it("keeps jitter inside its band and under the cap", async () => {
    const policy: RetryPolicy = { baseMs: 1_000, capMs: 300_000, jitter: 0.2 };
    for (let i = 0; i < 20; i++) {
      const v = await ms(policy, 1);
      expect(v).toBeGreaterThanOrEqual(800);
      expect(v).toBeLessThanOrEqual(1_200);
      expect(await ms(policy, 30)).toBeLessThanOrEqual(300_000);
    }
  });

  it("is the outbox's old schedule to the second", async () => {
    // The literal failJob ran before the policy existed.
    for (const n of [1, 2, 3, 4, 5]) {
      const rows = await db!.execute<{ same: boolean }>(sql`
        SELECT (${retryAtSql(OUTBOX_RETRY, sql`${n}::int`, { from: sql`'2026-01-01T00:00:00Z'::timestamptz` })})
          = ('2026-01-01T00:00:00Z'::timestamptz + make_interval(mins => power(2, ${n}::int)::int)) AS same`);
      expect(rows[0]!.same, `attempt ${n}`).toBe(true);
    }
  });
});

import { migrate } from "@/scripts/migrate";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { assertIntegrationDatabase } from "@codefox/shared/testing/db-guard.ts";
import { truncateAll } from "@codefox/shared/testing/truncate.ts";
import type { Database } from "@/lib/db/client";

export const TEST_DATABASE_URL = process.env.COMMUNICATIONS_TEST_DATABASE_URL
  ?? "postgres://communications_test:communications_test@127.0.0.1:54426/communications_test";

/**
 * The owner's URL, for the two things the runtime login may not do: migrate, and the reset's TRUNCATE. Set when the
 * suite runs as `communications_app`, so a grant the role lacks fails here as a test. Unset, the suite's own URL.
 */
export const TEST_OWNER_DATABASE_URL = process.env.COMMUNICATIONS_TEST_OWNER_DATABASE_URL ?? TEST_DATABASE_URL;

/**
 * Read when this module loads: every integration file later points `process.env.DATABASE_URL` at the test database,
 * and the guard's "must differ from DATABASE_URL" check would then refuse every run.
 */
const DATABASE_URL_BEFORE_SETUP = process.env.DATABASE_URL;

/**
 * This helper truncates every table, so it runs only against a provably disposable test database: NODE_ENV=test, a
 * loopback host outside CI, a URL other than `DATABASE_URL`, and a name marked test.
 */
function assertDisposableTestDatabase(url = TEST_DATABASE_URL): void {
  assertIntegrationDatabase({
    NODE_ENV: process.env.NODE_ENV,
    TEST_DATABASE_URL: url,
    DATABASE_URL: DATABASE_URL_BEFORE_SETUP,
    CI: process.env.CI,
  });
}

const KEEP = ["schema_migrations"];

export async function prepareTestDatabase(): Promise<void> {
  assertDisposableTestDatabase();
  assertDisposableTestDatabase(TEST_OWNER_DATABASE_URL);
  await migrate(TEST_OWNER_DATABASE_URL);
  await migrate(TEST_OWNER_DATABASE_URL);
}

export async function resetTestDatabase(): Promise<void> {
  assertDisposableTestDatabase(TEST_OWNER_DATABASE_URL);
  const client = postgres(TEST_OWNER_DATABASE_URL, { max: 1 });
  try {
    await truncateAll(client, {
      keep: KEEP,
      after: async (tx) => {
        await tx.unsafe("insert into inboxes (id, name, slug) values ('00000000-0000-4000-8000-000000000001', 'General', 'general')");
      },
    });
  } finally {
    await client.end();
  }
}

export async function deactivateTestUser(db: Database, userId: string): Promise<void> {
  assertDisposableTestDatabase();
  await db.execute(sql`update users set status = 'deactivated' where id = ${userId}`);
}

export async function expireTestSessions(db: Database, userId: string): Promise<void> {
  assertDisposableTestDatabase();
  await db.execute(sql`update staff_sessions set expires_at = now() - interval '1 second' where user_id = ${userId}`);
}

export async function expireTestVisitorSession(db: Database, digest: string): Promise<void> {
  assertDisposableTestDatabase();
  await db.execute(sql`update visitor_sessions set expires_at = now() - interval '1 second' where token_digest = ${digest}`);
}

export async function interruptTestAiRun(db: Database, runId: string): Promise<void> {
  assertDisposableTestDatabase();
  await db.execute(sql`update ai_runs set state = 'running', started_at = clock_timestamp() - interval '91 seconds' where id = ${runId}`);
}
export async function reserveTestAiBudget(db: Database, scope: string, count: number): Promise<void> {
  assertDisposableTestDatabase();
  await db.execute(sql`insert into ai_daily_budgets (scope, day, reserved) values (${scope}, (clock_timestamp() at time zone 'UTC')::date, ${count}) on conflict (scope, day) do update set reserved = excluded.reserved`);
}
export async function resetTestAiRateWindow(db: Database): Promise<void> {
  assertDisposableTestDatabase();
  await db.execute(sql`update request_limits set window_started_at = clock_timestamp() - interval '61 seconds' where key like 'ai:%'`);
}

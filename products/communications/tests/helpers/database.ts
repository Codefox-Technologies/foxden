import { migrate } from "@/scripts/migrate";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { assertIntegrationDatabase } from "@codefox/shared/testing/db-guard.ts";
import { truncateAll } from "@codefox/shared/testing/truncate.ts";
import type { Database } from "@/lib/db/client";

export const TEST_DATABASE_URL = process.env.COMMUNICATIONS_TEST_DATABASE_URL
  ?? "postgres://communications_test:communications_test@127.0.0.1:54426/communications_test";

/**
 * The owner's URL, for the two things the runtime login `communications_app` may not do: migrate, and the reset's
 * TRUNCATE. Set when the suite runs as that login (communications-verify.yml's `integration as communications_app`
 * test entry), so a grant the app needs and the role lacks fails here as a test. Unset, the suite's own URL, as before.
 */
export const TEST_OWNER_DATABASE_URL = process.env.COMMUNICATIONS_TEST_OWNER_DATABASE_URL ?? TEST_DATABASE_URL;

/**
 * `DATABASE_URL` as it stood when this module loaded. Every integration file then points
 * `process.env.DATABASE_URL` at the test database in its `beforeAll`, so reading it later would compare
 * the test URL with itself and the guard's "must differ from DATABASE_URL" check would refuse every run.
 */
const DATABASE_URL_BEFORE_SETUP = process.env.DATABASE_URL;

/**
 * This helper truncates every table, so it refuses to run against anything that is not provably a
 * disposable test database: the suite's guard (`@codefox/shared/testing/db-guard`) wants NODE_ENV=test
 * (vitest sets it), a loopback host outside CI, a URL other than `DATABASE_URL`, and a database name
 * marked test (`communications_test`, `communications_test_slack`), so two people or agents can each
 * keep their own database in the same postgres instead of truncating each other's rows mid-run.
 */
function assertDisposableTestDatabase(url = TEST_DATABASE_URL): void {
  assertIntegrationDatabase({
    NODE_ENV: process.env.NODE_ENV,
    TEST_DATABASE_URL: url,
    DATABASE_URL: DATABASE_URL_BEFORE_SETUP,
    CI: process.env.CI,
  });
}

/**
 * What the reset leaves alone: the migration ledger. (The hand-kept list this replaced never named
 * `message_attachments` or `slack_user_links`; CASCADE emptied them anyway, and now nothing has to remember them.)
 */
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

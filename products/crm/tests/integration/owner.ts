import postgres from "postgres";
import { assertIntegrationDatabase } from "@codefox/shared/testing/db-guard.ts";

/**
 * The database owner's URL, for the few tests that do what only the owner may: re-run a migration's SQL, alter a
 * column back, or create and drop a scratch database (the compose migrate one-shot's job, which these tests stand in
 * for). Production's app connects as `fennec_app`, which owns nothing (scripts/runtime-role.mjs), and CI runs this
 * suite as it; `FENNEC_TEST_OWNER_DATABASE_URL` then names the owner. Unset, it is the suite's own URL, as before.
 *
 * Read after setup.ts has pointed DATABASE_URL at the vetted TEST_DATABASE_URL, and held to the same guards.
 */
export function ownerUrl(): string {
  const url = process.env.FENNEC_TEST_OWNER_DATABASE_URL || process.env.DATABASE_URL;
  return assertIntegrationDatabase({ NODE_ENV: process.env.NODE_ENV, TEST_DATABASE_URL: url, CI: process.env.CI });
}

/** A one-connection client on `ownerUrl()`, for a test's migration SQL. The caller ends it. */
export function ownerSql(): postgres.Sql {
  return postgres(ownerUrl(), { max: 1, onnotice: () => {} });
}

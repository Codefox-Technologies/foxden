import postgres from "postgres";
import { assertIntegrationDatabase } from "@codefox/shared/testing/db-guard.ts";

/**
 * For the few tests that do what only the database's owner may: re-run a migration's SQL, alter a column
 * back, or make a scratch database. The app connects as `fennec_app`, which owns nothing, and CI runs this
 * suite as it; `FENNEC_TEST_OWNER_DATABASE_URL` then names the owner. Unset, it is the suite's own URL.
 * Read after setup.ts has vetted DATABASE_URL, and held to the same guards.
 */
export function ownerUrl(): string {
  const url = process.env.FENNEC_TEST_OWNER_DATABASE_URL || process.env.DATABASE_URL;
  return assertIntegrationDatabase({ NODE_ENV: process.env.NODE_ENV, TEST_DATABASE_URL: url, CI: process.env.CI });
}

/** One connection. The caller ends it. */
export function ownerSql(): postgres.Sql {
  return postgres(ownerUrl(), { max: 1, onnotice: () => {} });
}

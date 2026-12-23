import { inject } from "vitest";
import { applyIntegrationEnvDefaults } from "@codefox/shared/testing/db-guard.ts";
import { withDatabase, workerDatabase } from "./worker-db";

// Before anything reads the environment (env() parses once): this file runs on its worker's copy of the
// test database (worker-db.ts), as the same login. Both URLs move together: the owner's names the
// runtime login's database when the suite runs as growth_app.
const pool = process.env.VITEST_POOL_ID;
if (!pool) throw new Error("VITEST_POOL_ID is unset: run the integration suite through vitest.integration.config.ts");
const own = workerDatabase(inject("growthTestTemplate"), pool);
if (process.env.DATABASE_URL) process.env.DATABASE_URL = withDatabase(process.env.DATABASE_URL, own);
if (process.env.GROWTH_TEST_OWNER_DATABASE_URL) {
  process.env.GROWTH_TEST_OWNER_DATABASE_URL = withDatabase(process.env.GROWTH_TEST_OWNER_DATABASE_URL, own);
}

// DATABASE_URL is never defaulted, and a non-loopback one is refused outside ephemeral CI.
applyIntegrationEnvDefaults(process.env, "growth-integration-test-secret-0123456789abcdef");

// A run of the country file's job asks a closed port on this machine, never DB-IP. A file that proves
// the fetch sets its own practice route.
process.env.GEO_SOURCE_URL ??= "http://127.0.0.1:9/no-country-file";
process.env.GEO_DIR ??= `${process.cwd()}/data/geo-int-default-${process.pid}`;

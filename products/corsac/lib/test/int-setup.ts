import { applyIntegrationEnvDefaults } from "@codefox/shared/testing/db-guard.ts";
import { testWorkers, workerDatabase } from "./worker-db";

// A worker past the first runs on its own copy of the database, the owner's connection included; processes a
// test starts inherit this environment.
const worker = Number(process.env.VITEST_POOL_ID);
if (testWorkers() > 1 && worker > 1) {
  process.env.DATABASE_URL = workerDatabase(process.env.CORSAC_TEST_BASE_DATABASE_URL!, worker);
  if (process.env.CORSAC_TEST_BASE_OWNER_URL) {
    process.env.CORSAC_TEST_OWNER_DATABASE_URL = workerDatabase(process.env.CORSAC_TEST_BASE_OWNER_URL, worker);
  }
}

// DATABASE_URL is never defaulted: its absence is a hard error.
process.env.STORAGE_DIR ??= "./data";
applyIntegrationEnvDefaults(process.env, "corsac-integration-test-secret-0");

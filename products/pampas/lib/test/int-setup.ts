import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inject } from "vitest";
import { applyIntegrationEnvDefaults } from "@codefox/shared/testing/db-guard.ts";
import { withDatabase, workerDatabase } from "./worker-db";

// Before anything reads the environment (env() parses once): this file runs on the copy of the test database that
// worker-db.ts made for its worker, as the same login. Both URLs move together: the owner's names the runtime login's
// database when the suite runs as pampas_app.
const pool = process.env.VITEST_POOL_ID;
if (!pool) throw new Error("VITEST_POOL_ID is unset: run the integration suite through vitest.integration.config.ts");
const own = workerDatabase(inject("pampasTestTemplate"), pool);
if (process.env.DATABASE_URL) process.env.DATABASE_URL = withDatabase(process.env.DATABASE_URL, own);
if (process.env.PAMPAS_TEST_OWNER_DATABASE_URL) {
  process.env.PAMPAS_TEST_OWNER_DATABASE_URL = withDatabase(process.env.PAMPAS_TEST_OWNER_DATABASE_URL, own);
}

// Integration-test env defaults, shared with Corsac. DATABASE_URL is never
// defaulted — its absence is a hard error there.
process.env.STORAGE_DIR = mkdtempSync(join(tmpdir(), "pampas-int-"));
applyIntegrationEnvDefaults(process.env, "pampas-integration-test-secret-0");
// The `none` backend alone counts as "no mail service" (mailConfigured), and then nothing claims a send. The suite
// reads every message from the mailbox, so it runs with the file mailbox on, as the e2e recipe does.
process.env.EMAIL_FILE_DIR ??= join(process.env.STORAGE_DIR, "mail");

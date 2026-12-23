import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyIntegrationEnvDefaults, assertIntegrationDatabase } from "@codefox/shared/testing/db-guard.ts";

// The disposable database from scripts/test-db.sh unless told otherwise; the shared guard refuses anything
// not named *_test or not on loopback.
process.env.SECHURA_TEST_CAPTURE_MAIL = "1";
process.env.TEST_DATABASE_URL ??= "postgres://postgres:test@127.0.0.1:54340/sechura_test";
const admin = assertIntegrationDatabase({ ...process.env, DATABASE_URL: undefined });
// The suite runs as wl_app, under forced row-level security; the portal's reads as wl_portal.
// TEST_DATABASE_URL (the superuser) is only for resets and scratch databases. scripts/test-db.sh gives
// both roles the password `test`.
const as = (role: string): string => {
  const u = new URL(admin);
  u.username = role;
  u.password = process.env.SECHURA_TEST_ROLE_PASSWORD ?? "test";
  return u.toString();
};
process.env.TEST_ADMIN_DATABASE_URL = admin;
process.env.DATABASE_URL = as("wl_app");
process.env.PORTAL_DATABASE_URL = as("wl_portal");
process.env.STORAGE_DIR = mkdtempSync(join(tmpdir(), "sechura-int-"));
applyIntegrationEnvDefaults(process.env, "sechura-integration-test-secret-000000000");

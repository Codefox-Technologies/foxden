#!/usr/bin/env node
/**
 * DATABASE_URL is the owner. With CAPE_DB_APP_PASSWORD set, the runtime login `cape_app` is made or brought back to
 * its grants.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { runMigrateCli } from "../packages/shared/src/db/migrate-cli.mjs";
import { CAPE_RUNTIME_ROLE } from "./runtime-role.mjs";

await runMigrateCli({
  postgres,
  product: "cape",
  migrationsDir: path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lib", "db", "migrations"),
  appPasswordEnv: "CAPE_DB_APP_PASSWORD",
  roles: CAPE_RUNTIME_ROLE,
});

#!/usr/bin/env node
/**
 * Usage: DATABASE_URL=postgres://... [CORSAC_DB_APP_PASSWORD=...] node scripts/db-migrate.mjs
 * DATABASE_URL is the owner. With CORSAC_DB_APP_PASSWORD set, the runtime login `corsac_app` is made or
 * brought back to its grants (`runtime-role.mjs`). Plain node.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { runMigrateCli } from "../packages/shared/src/db/migrate-cli.mjs";
import { CORSAC_RUNTIME_ROLE } from "./runtime-role.mjs";

await runMigrateCli({
  postgres,
  product: "corsac",
  migrationsDir: path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lib", "db", "migrations"),
  appPasswordEnv: "CORSAC_DB_APP_PASSWORD",
  roles: CORSAC_RUNTIME_ROLE,
});

#!/usr/bin/env node
/**
 * Usage: DATABASE_URL=postgres://... [PAMPAS_DB_APP_PASSWORD=...] node scripts/db-migrate.mjs
 * DATABASE_URL is the owner. With PAMPAS_DB_APP_PASSWORD set, the runtime login `pampas_app` is then made or brought
 * back to its grants (`runtime-role.mjs`).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { runMigrateCli } from "../packages/shared/src/db/migrate-cli.mjs";
import { PAMPAS_RUNTIME_ROLE } from "./runtime-role.mjs";

await runMigrateCli({
  postgres,
  product: "pampas",
  migrationsDir: path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lib", "db", "migrations"),
  appPasswordEnv: "PAMPAS_DB_APP_PASSWORD",
  roles: PAMPAS_RUNTIME_ROLE,
});

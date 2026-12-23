#!/usr/bin/env node
/**
 * Usage: DATABASE_URL=postgres://... [GROWTH_DB_APP_PASSWORD=...] node scripts/db-migrate.mjs
 * DATABASE_URL is the owner. With GROWTH_DB_APP_PASSWORD set, the runtime login `growth_app` is then
 * made or brought back to its grants (`runtime-role.mjs`).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { runMigrateCli } from "../packages/shared/src/db/migrate-cli.mjs";
import { GROWTH_RUNTIME_ROLE } from "./runtime-role.mjs";

await runMigrateCli({
  postgres,
  product: "growth",
  migrationsDir: path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lib", "db", "migrations"),
  appPasswordEnv: "GROWTH_DB_APP_PASSWORD",
  roles: GROWTH_RUNTIME_ROLE,
});

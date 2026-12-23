#!/usr/bin/env node
/**
 * Usage: DATABASE_URL=postgres://... [ADMIN_DB_APP_PASSWORD=...] node scripts/db-migrate.mjs
 * DATABASE_URL is the owner. With ADMIN_DB_APP_PASSWORD set, the runtime login `admin_app` is made or brought
 * back to its grants (`runtime-role.mjs`).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { runMigrateCli } from "../../../packages/shared/src/db/migrate-cli.mjs";
import { ADMIN_RUNTIME_ROLE } from "./runtime-role.mjs";

await runMigrateCli({
  postgres,
  product: "admin",
  migrationsDir: path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "db", "migrations"),
  appPasswordEnv: "ADMIN_DB_APP_PASSWORD",
  roles: ADMIN_RUNTIME_ROLE,
});

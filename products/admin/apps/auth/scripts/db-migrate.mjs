#!/usr/bin/env node
/**
 * Usage: DATABASE_URL=postgres://... [ADMIN_DB_APP_PASSWORD=...] node scripts/db-migrate.mjs
 *
 * DATABASE_URL is the owner. With ADMIN_DB_APP_PASSWORD set, the runtime login `admin_app` is then made or brought
 * back to its grants (`runtime-role.mjs`): what the console connects as on a real deployment.
 *
 * The one-shot itself is the suite's (`packages/shared/src/db/migrate-cli.mjs`): the guard, the client and the
 * role tail live there, and every product's script is this data shim. Plain node, this product's own postgres.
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

#!/usr/bin/env node
/**
 * Usage: DATABASE_URL=postgres://... node scripts/db-migrate.mjs
 * Connected as a superuser, this first creates or repairs the four roles (lib/db/roles.sql), gives LOGIN and a
 * password to each of WL_OWNER_PASSWORD / WL_APP_PASSWORD / WL_PORTAL_PASSWORD that is set, and runs the
 * migrations AS wl_owner, so wl_owner owns what they create. It runs roles.sql once more afterwards, because
 * only a superuser can take EXECUTE off the functions of an extension a migration installed. Connected as
 * wl_owner, it just runs the migrations.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { runMigrateCli } from "../packages/shared/src/db/migrate-cli.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(HERE, "..", "lib", "db", "migrations");
const ROLES_SQL = path.join(HERE, "..", "lib", "db", "roles.sql");
const rolesSql = await readFile(ROLES_SQL, "utf8");
let bootstrap = false;
await runMigrateCli({
  postgres,
  product: "sechura",
  migrationsDir: MIGRATIONS_DIR,
  async beforeMigrations(sql) {
    const [me] = await sql`SELECT rolsuper FROM pg_roles WHERE rolname = current_user`;
    bootstrap = me?.rolsuper === true;
    if (!bootstrap) return;
    await sql.unsafe(rolesSql);
    for (const [role, key] of [["wl_owner", "WL_OWNER_PASSWORD"], ["wl_app", "WL_APP_PASSWORD"], ["wl_portal", "WL_PORTAL_PASSWORD"]]) {
      const password = process.env[key];
      if (password) await sql.unsafe(`ALTER ROLE ${role} LOGIN PASSWORD '${password.replaceAll("'", "''")}'`);
    }
    await sql`SET ROLE wl_owner`;
  },
  async afterMigrations({ url }) {
    if (!bootstrap) return;
    const owner = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await owner.unsafe(rolesSql);
    } finally {
      await owner.end();
    }
  },
});

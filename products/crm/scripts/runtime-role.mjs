#!/usr/bin/env node
/**
 * The runtime login, `fennec_app`: what the app, the worker and the MCP server connect as on a real deployment. It
 * owns nothing, so it cannot alter or drop the schema, empty a table, switch a trigger off or create in `public`; it
 * reads and writes rows, uses sequences and runs functions (pg_trgm's `similarity` and `%` included: the extension is
 * created by the owner in migration 0055, so its functions sit in `public` and the role only executes them).
 *
 * Made by the owner right after the migrations (`db-migrate.mjs`, when `FENNEC_DB_APP_PASSWORD` is set), so a restore
 * (`deploy/restore.sh`, whose `up -d` re-runs the migrate one-shot) gets its grants back too. A script step, not a
 * migration: the password belongs to the box. Idempotent; each run sets the password again and re-asserts the
 * attributes and grants, so a role someone widened by hand is narrowed back and a table a migration added reaches it.
 *
 * The work is the suite's `packages/shared/src/db/roles.mjs` (Cape's pattern, generalised); this file holds what is
 * Fennec's own: the options below. Plain JS under bare node, beside db-migrate.mjs in the image.
 *
 * Run alone, it does the role and nothing else (no migration, no bootstrap): the repair for a database restored from
 * a dump taken before the role existed (an updater rollback over the first update that brought it):
 *   DATABASE_URL=<owner url> FENNEC_DB_APP_PASSWORD=... node scripts/runtime-role.mjs
 */
import { pathToFileURL } from "node:url";
import { ensureGrants, ensureRoles } from "../packages/shared/src/db/roles.mjs";

export const FENNEC_RUNTIME_ROLE = Object.freeze({
  product: "fennec",
  // Three processes hold a pool each (app, worker, mcp): `max: 10` for pages and writes plus the report engine's
  // `max: 3` (src/db/client.ts), 39 at most, and a `docker compose exec app` script or two on top. A runtime role is
  // never unlimited (suite database plan §7.1); 60 leaves the owner (migrate, backups, the updater's snapshot) room
  // under Postgres' default 100.
  connectionLimit: 60,
  // The migration ledger is the owner's: nothing at runtime writes it.
  revokes: [{ tables: ["schema_migrations"], privileges: ["INSERT", "UPDATE", "DELETE"] }],
});

/**
 * @param {import("postgres").Sql} sql an owner connection to the database the role is for
 * @param {string} password
 */
export async function ensureRuntimeRole(sql, password, role = "fennec_app") {
  const opts = { ...FENNEC_RUNTIME_ROLE, role };
  await ensureRoles(sql, { ...opts, password });
  await ensureGrants(sql, opts);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL;
  const password = process.env.FENNEC_DB_APP_PASSWORD;
  if (!url || !password) {
    console.error("DATABASE_URL (the owner) and FENNEC_DB_APP_PASSWORD are required");
    process.exit(1);
  }
  const { default: postgres } = await import("postgres");
  const owner = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await ensureRuntimeRole(owner, password);
    console.log("Runtime login fennec_app is in place.");
  } finally {
    await owner.end();
  }
}

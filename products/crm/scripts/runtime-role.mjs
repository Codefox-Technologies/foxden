#!/usr/bin/env node
/**
 * The runtime login, `fennec_app`: what the app and the worker connect as on a real deployment. It owns
 * nothing, so it cannot change the schema.
 * Made right after the migrations (`db-migrate.mjs`, when `FENNEC_DB_APP_PASSWORD` is set), so a restore
 * gets its grants back too. Not a migration: the password belongs to the box. Each run re-asserts the
 * attributes and grants, so a role widened by hand is narrowed back.
 * Run alone, it repairs a database restored from a dump taken before the role existed:
 *
 *   DATABASE_URL=<owner url> FENNEC_DB_APP_PASSWORD=... node scripts/runtime-role.mjs
 */
import { pathToFileURL } from "node:url";
import { ensureGrants, ensureRoles } from "../packages/shared/src/db/roles.mjs";

export const FENNEC_RUNTIME_ROLE = Object.freeze({
  product: "fennec",
  // Up to three processes hold a pool each: `max: 10` plus the report engine's `max: 3` (src/db/client.ts),
  // 39 at most, and a script or two on top. Never unlimited: 60 leaves the owner room under Postgres'
  // default 100.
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

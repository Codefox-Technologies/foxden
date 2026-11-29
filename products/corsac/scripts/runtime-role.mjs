/**
 * The runtime login, `corsac_app`: what the app and the worker connect as on a real deployment (suite database plan
 * §7.1, M0a-ii). It owns nothing, so a stolen DATABASE_URL reaches rows, never the schema: no DROP, no ALTER, no
 * TRUNCATE, no CREATE in `public`. Made by the owner after the migrations (`db-migrate.mjs`, when
 * `CORSAC_DB_APP_PASSWORD` is set); a restore makes it again, because `up -d` runs `migrate` before the app. A script
 * step, not a migration: the password belongs to the box. Idempotent; each run sets the password again and re-asserts
 * every attribute and grant, so a table a migration added reaches the role.
 *
 * The work is the suite's `packages/shared/src/db/roles.mjs` (Cape's pattern, generalised); this file is what is
 * Corsac's own: the options below.
 *
 * Plain JS under bare node (the image runs it beside db-migrate.mjs); the caller passes its `postgres` client.
 */
import { ensureGrants, ensureRoles } from "../packages/shared/src/db/roles.mjs";

export const CORSAC_RUNTIME_ROLE = Object.freeze({
  product: "corsac",
  // The app's pool (10, lib/db/client.ts) and the worker's (10), plus a `docker compose exec app` script or two
  // (scripts/promote-user.ts, create-api-key.ts), with room to spare: a runtime role is never unlimited (suite
  // database plan §7.1).
  connectionLimit: 30,
  revokes: [
    // The migration ledger is the owner's: the runtime only reads it.
    { tables: ["schema_migrations"], privileges: ["INSERT", "UPDATE", "DELETE"] },
  ],
});

/**
 * @param {import("postgres").Sql} sql an owner connection to the database the role is for
 * @param {string} password
 */
export async function ensureRuntimeRole(sql, password) {
  await ensureRoles(sql, { ...CORSAC_RUNTIME_ROLE, password });
  await ensureGrants(sql, CORSAC_RUNTIME_ROLE);
}

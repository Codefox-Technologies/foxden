/**
 * The runtime login, `admin_app`: what the console (the app container) connects as on a real deployment. It owns
 * nothing, so it cannot drop or alter the schema, empty a table or create in `public`; it reads and writes rows, uses
 * sequences and runs functions. Made by the owner (`auth`) after the migrations (`db-migrate.mjs`, when
 * `ADMIN_DB_APP_PASSWORD` is set), which `deploy/restore.sh` runs again after a restore: a script step, not a
 * migration, because the password belongs to the box. Idempotent; each run sets the password again and re-asserts the
 * attributes and grants.
 *
 * The identity keyring lives in `signing_keys` (wrapped under APP_SECRET, `modules/keys/service.ts`): the runtime
 * reads it, inserts a new key and moves one through its statuses, all row writes under a transaction-scoped advisory
 * lock, which every login may take. Nothing in the app needs more than the blanket grants: no LISTEN, no temporary
 * tables, no TRUNCATE, no DDL at runtime.
 *
 * The work is the suite's `packages/shared/src/db/roles.mjs`; this file is Admin's options. Plain JS under bare node
 * (the image runs it beside db-migrate.mjs); the caller passes its `postgres` client.
 */
import { ensureGrants, ensureRoles } from "../../../packages/shared/src/db/roles.mjs";

export const ADMIN_RUNTIME_ROLE = Object.freeze({
  product: "admin",
  // The app's pool (10, src/db/client.ts) and a `docker compose exec` script or two (provision-oauth-client.mjs), with
  // room for an old and a new container overlapping on a recreate: a runtime role is never unlimited (suite database
  // plan §7.1).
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
export async function ensureRuntimeRole(sql, password, role = "admin_app") {
  const opts = { ...ADMIN_RUNTIME_ROLE, role };
  await ensureRoles(sql, { ...opts, password });
  await ensureGrants(sql, opts);
}

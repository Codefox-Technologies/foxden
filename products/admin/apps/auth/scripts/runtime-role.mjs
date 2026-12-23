/**
 * The runtime login, `admin_app`: it owns nothing, so it cannot alter the schema, empty a table or create in
 * `public`. A script step, not a migration, because the password belongs to the box; `deploy/restore.sh` runs
 * it again after a restore. Idempotent.
 * Nothing in the app needs more than row grants: no LISTEN, temporary tables, TRUNCATE or DDL at runtime.
 */
import { ensureGrants, ensureRoles } from "../../../packages/shared/src/db/roles.mjs";

export const ADMIN_RUNTIME_ROLE = Object.freeze({
  product: "admin",
  // The app's pool (10, src/db/client.ts) and a script or two, twice over for the overlap of a recreate. A
  // runtime role is never unlimited.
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

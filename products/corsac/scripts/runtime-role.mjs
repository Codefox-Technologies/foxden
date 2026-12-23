/**
 * The login the app and the worker connect as. It owns nothing, so a stolen DATABASE_URL reaches rows, never
 * the schema. Not a migration: the password belongs to the box. Every run sets the password again and
 * re-asserts every grant, so a new table reaches the role. Runs under plain node.
 */
import { ensureGrants, ensureRoles } from "../packages/shared/src/db/roles.mjs";

export const CORSAC_RUNTIME_ROLE = Object.freeze({
  product: "corsac",
  // The app's pool (10) and the worker's (10), plus a script or two: a runtime role is never unlimited.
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

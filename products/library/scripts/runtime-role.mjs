/**
 * The runtime login, `library_app`: what the app, the collab service and the extractor connect as on a real
 * deployment. It owns nothing, so it cannot drop or alter the schema, switch a trigger off (versions' immutability,
 * the append-only audit) or create in `public`; it reads and writes rows, uses sequences and runs functions. Made by
 * the owner after the migrations (`db-migrate.mjs`, when `LIBRARY_DB_APP_PASSWORD` is set), which `deploy/restore.sh`
 * runs again after a restore: a script step, not a migration, because the password belongs to the box. Idempotent;
 * each run sets the password again and re-asserts the attributes and grants.
 *
 * The work is the suite's `packages/shared/src/db/roles.mjs`; this file is Library's options. What Library needs
 * beyond the blanket grants, and why none of it is a grant of its own:
 *  - LISTEN / NOTIFY (`pg_notify` on the doc, clash, thread, proposal and access channels): no privilege, only CONNECT.
 *  - Session advisory locks (collab's room locks, a mirror run's lock): `pg_advisory_lock*` are executable by PUBLIC.
 *  - `SET LOCAL library.purge = 'on'`: a custom setting, which any login may set.
 *  - `library_search_document` and the other functions (pinned to `search_path = public` by 0011): EXECUTE, granted
 *    on every function in `public`; the triggers run as the caller, on tables the role may already write.
 *  - No temporary tables anywhere, so no TEMPORARY.
 *
 * Plain JS under bare node (the image runs it beside db-migrate.mjs); the caller passes its `postgres` client.
 */
import { ensureGrants, ensureRoles } from "../packages/shared/src/db/roles.mjs";

export const LIBRARY_RUNTIME_ROLE = Object.freeze({
  product: "library",
  // Three pools of 10 (app, collab, extractor: lib/db/client.ts), each process's LISTEN connection, collab's room-lock
  // connection, an export's own reader or two (dedicatedDb) and a `docker compose exec` script, with room to spare: a
  // runtime role is never unlimited (suite database plan §7.1).
  connectionLimit: 60,
  revokes: [
    // The migration ledger is the owner's: the runtime only reads it.
    { tables: ["schema_migrations"], privileges: ["INSERT", "UPDATE", "DELETE"] },
  ],
});

/**
 * @param {import("postgres").Sql} sql an owner connection to the database the role is for
 * @param {string} password
 */
export async function ensureRuntimeRole(sql, password, role = "library_app") {
  const opts = { ...LIBRARY_RUNTIME_ROLE, role };
  await ensureRoles(sql, { ...opts, password });
  await ensureGrants(sql, opts);
}

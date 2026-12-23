/**
 * The runtime login owns nothing, so it cannot alter the schema or switch a trigger off (versions'
 * immutability, the append-only audit). A script step, not a migration, because the password belongs to
 * the box; `deploy/restore.sh` runs it again after a restore. LISTEN / NOTIFY, advisory locks and
 * `library.purge` need no grant. Plain JS under bare node.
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

export async function ensureRuntimeRole(sql, password, role = "library_app") {
  const opts = { ...LIBRARY_RUNTIME_ROLE, role };
  await ensureRoles(sql, { ...opts, password });
  await ensureGrants(sql, opts);
}

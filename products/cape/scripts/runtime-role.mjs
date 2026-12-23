/**
 * The runtime login `cape_app` owns nothing, so it cannot disable the lease and append-only triggers, and holds no
 * TRUNCATE but on `report_*`. A script step, not a migration, because the password belongs to the box. Idempotent: a
 * role someone widened by hand is narrowed back.
 */
import { ensureGrants, ensureRoles } from "../packages/shared/src/db/roles.mjs";

export const CAPE_RUNTIME_ROLE = Object.freeze({
  product: "cape",
  // A runtime role is never unlimited: the app's pool, the engine's, its witness and a script or two, with room to
  // spare.
  connectionLimit: 40,
  // `scripts/reports-load.ts` builds its rollups in `CREATE TEMP TABLE … ON COMMIT DROP`; PUBLIC no longer has it.
  temporary: true,
  revokes: [
    // The call log and the access log are append-only, and the migration ledger is the owner's: the runtime only reads it
    // (healthz counts it). Revoked after the blanket grant, every run.
    { tables: ["call_events", "access_log"], privileges: ["UPDATE", "DELETE"] },
    { tables: ["schema_migrations"], privileges: ["INSERT", "UPDATE", "DELETE"] },
  ],
  // The projector's own tables, redrawn with TRUNCATE by design. Re-run after every migration, so a new `report_*`
  // table gets it too. `\_` is a literal underscore to LIKE.
  truncateLike: "report\\_%",
});

/**
 * @param {import("postgres").Sql} sql an owner connection to the database the role is for
 * @param {string} password
 */
export async function ensureRuntimeRole(sql, password, role = "cape_app") {
  const opts = { ...CAPE_RUNTIME_ROLE, role };
  await ensureRoles(sql, { ...opts, password });
  await ensureGrants(sql, opts);
}

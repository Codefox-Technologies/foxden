/**
 * Stage 11 P2: the runtime login, `cape_app` — what the app and the engine connect as on a real deployment. It owns
 * nothing, so it cannot `ALTER TABLE … DISABLE TRIGGER` (the lease lifecycle of 0004, the append-only ledgers of 0035)
 * and holds no TRUNCATE (but on the Reports projections, below), TRIGGER or REFERENCES; it reads and writes rows, uses
 * sequences and runs functions. Made by the
 * owner after the migrations (`db-migrate.mjs`, when `CAPE_DB_APP_PASSWORD` is set) and by `deploy/restore.sh`: a script
 * step, not a migration, because the password belongs to the box and migrations are frozen. Idempotent; each run sets
 * the password again and re-asserts the attributes, so a role someone widened by hand is narrowed back.
 *
 * The work is the suite's `packages/shared/src/db/roles.mjs` (Cape's pattern, generalised); this file is what is
 * Cape's own: the options below.
 *
 * Plain JS under bare node (the image runs it beside db-migrate.mjs); the caller passes its `postgres` client.
 */
import { ensureGrants, ensureRoles } from "../packages/shared/src/db/roles.mjs";

export const CAPE_RUNTIME_ROLE = Object.freeze({
  product: "cape",
  // The app's pool (10) and the engine's (10) plus the engine's witness and a `docker exec` script or two, with room
  // to spare: a runtime role is never unlimited (suite database plan §7.1).
  connectionLimit: 40,
  // `scripts/reports-load.ts` builds its rollups in `CREATE TEMP TABLE … ON COMMIT DROP`; PUBLIC no longer has it.
  temporary: true,
  revokes: [
    // Full review (database I1): the call log and the access log are append-only (0070), and the migration ledger is
    // the owner's: the runtime only reads it (healthz counts it). Revoked after the blanket grant, every run.
    { tables: ["call_events", "access_log"], privileges: ["UPDATE", "DELETE"] },
    { tables: ["schema_migrations"], privileges: ["INSERT", "UPDATE", "DELETE"] },
  ],
  // The one exception: the Reports projector's own tables (`report_*`) are projections of the log, and redrawing or
  // rebuilding them is a TRUNCATE by design (`lib/reports/project.ts`). Nothing guards them; the log they are drawn
  // from stays out of reach. Re-run after every migration, so a new `report_*` table gets it too. A parameter (review
  // M3): `\_` is a literal underscore to LIKE, which otherwise reads `_` as any one character.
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

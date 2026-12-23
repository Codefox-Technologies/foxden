/**
 * The runtime login, `communications_app`: what the app and the worker connect as on a deployment. It owns nothing,
 * so it cannot alter or drop the schema, empty a table or create in `public`.
 * A script step after the migrations, not a migration, because the password belongs to the box. Idempotent; each run
 * sets the password and re-asserts every attribute and grant.
 */
import type { Sql } from "postgres";
import { ensureGrants, ensureRoles, type RoleOptions } from "../packages/shared/src/db/roles.mjs";

export const COMMUNICATIONS_RUNTIME_ROLE = Object.freeze({
  product: "communications",
  // The app's pool (10) and the worker's (its own 10, plus up to 10 more if a module it loads opens the shared
  // singleton), with room for two operator CLIs at once (`docker compose exec app npm run …`, 10 each). A runtime role
  // is never unlimited.
  connectionLimit: 50,
  // The migration ledger is the owner's: the runtime never writes it.
  revokes: [{ tables: ["schema_migrations"], privileges: ["INSERT", "UPDATE", "DELETE"] }],
} satisfies RoleOptions);

/**
 * @param sql an owner connection to the database the role is for
 * @param role overridable for tests that make a throwaway login beside the real one
 */
export async function ensureRuntimeRole(sql: Sql, password: string, role = "communications_app"): Promise<void> {
  const opts = { ...COMMUNICATIONS_RUNTIME_ROLE, role };
  // roles.d.mts types `sql` with packages/shared's own copy of postgres; the client is this product's, same API.
  const owner = sql as unknown as Parameters<typeof ensureRoles>[0];
  await ensureRoles(owner, { ...opts, password });
  await ensureGrants(owner, opts);
}

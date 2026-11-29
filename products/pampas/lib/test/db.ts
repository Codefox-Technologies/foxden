import postgres from "postgres";
import { truncateAll } from "@codefox/shared/testing/truncate";
import { sql } from "@/lib/db/client";

/**
 * The suite can run as the runtime login `pampas_app` (DATABASE_URL), as production does. TRUNCATE is exactly what
 * that login may not do, so the reset between tests then goes through the owner's connection,
 * `PAMPAS_TEST_OWNER_DATABASE_URL` (Cape's arrangement). Unset, the reset uses the suite's own connection, as before.
 */
const ownerUrl = process.env.PAMPAS_TEST_OWNER_DATABASE_URL;
const resetSql = ownerUrl ? postgres(ownerUrl, { max: 1, onnotice: () => {} }) : sql;

/**
 * Tables `resetDb` leaves alone: the migration ledger and the instance's
 * settings row (a migration seeds it). The MCP audit rail's six tables, which
 * the old hand-kept list had forgotten, are emptied like everything else now,
 * so their rows no longer leak from one test into the next.
 */
const KEEP = ["schema_migrations", "instance_settings"];

/** How long one reset waits for a table lock before it says who holds it, and how many times it tries. */
const LOCK_WAIT = "4s";
const ATTEMPTS = 3;

/**
 * Who in this database holds a transaction open, other than the reset itself: the sessions a TRUNCATE waits behind.
 * Ids, user, state, transaction age and the start of the query; never a parameter.
 */
async function lockHolders(): Promise<string> {
  const rows = (await resetSql.unsafe(
    `SELECT pid, usename, state, round(extract(epoch FROM now() - xact_start))::int AS xact_s, left(query, 160) AS query
       FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid() AND xact_start IS NOT NULL`,
  )) as Array<{ pid: number; usename: string; state: string; xact_s: number; query: string }>;
  return rows.length === 0
    ? "none found"
    : rows.map((r) => `pid ${r.pid} ${r.usename} ${r.state} for ${r.xact_s}s: ${r.query.replace(/\s+/g, " ")}`).join(" | ");
}

/**
 * Truncate every domain table between integration tests (everything in `public` but `KEEP`).
 *
 * On CI's `pampas_app` leg this reset has hung in a `beforeEach` past the hook timeout, in a different file each time,
 * and never locally: a TRUNCATE waiting on a lock another session holds. So a reset no longer waits blind: each try
 * waits at most `LOCK_WAIT`, says which sessions hold transactions open when it has to wait, and tries again; after
 * `ATTEMPTS` it fails naming them, instead of as a bare "Hook timed out".
 */
export async function resetDb(): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await truncateAll(resetSql, {
        keep: KEEP,
        before: async (tx) => {
          await tx.unsafe(`SET LOCAL lock_timeout = '${LOCK_WAIT}'`);
        },
      });
      return;
    } catch (error) {
      if ((error as { code?: string }).code !== "55P03") throw error;
      const holders = await lockHolders();
      if (attempt >= ATTEMPTS) {
        throw new Error(`resetDb: TRUNCATE could not take its locks in ${ATTEMPTS} tries of ${LOCK_WAIT}; held by: ${holders}`);
      }
      console.warn(`[resetDb] TRUNCATE waited ${LOCK_WAIT} for a lock (try ${attempt}); held by: ${holders}`);
    }
  }
}

import postgres from "postgres";
import { truncateAll } from "@codefox/shared/testing/truncate";
import { sql } from "@/lib/db/client";

/** The runtime login `pampas_app` may not TRUNCATE, so the reset between tests then uses the owner's connection. */
const ownerUrl = process.env.PAMPAS_TEST_OWNER_DATABASE_URL;
const resetSql = ownerUrl ? postgres(ownerUrl, { max: 1, onnotice: () => {} }) : sql;

const KEEP = ["schema_migrations", "instance_settings"];

/** How long one reset waits for a table lock before it says who holds it, and how many times it tries. */
const LOCK_WAIT = "4s";
const ATTEMPTS = 3;

/** Never a query's parameters. */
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
 * A TRUNCATE can wait on a lock another session holds, so each try waits at most `LOCK_WAIT`, and the last failure
 * names the sessions instead of a bare "Hook timed out".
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

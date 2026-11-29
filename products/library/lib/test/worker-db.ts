/**
 * A database for each vitest worker, so the integration suite runs its files side by side (vitest.integration.config.ts).
 *
 * The migrated test database (`DATABASE_URL`: what `npm run db:test` printed, or CI's) is a template. Before a run,
 * `int-databases.ts` copies it once per worker, `<it>_w1` to `<it>_w<maxWorkers>`; before each file, `int-worker.ts`
 * points the file at the copy named for its VITEST_POOL_ID, which no other file running at that moment holds. A file
 * therefore sees what the files before it on the same worker left, as every file saw on the one shared database when
 * they ran one at a time.
 *
 * What a database cannot keep apart is the cluster's: its roles. `library_app` is one role for every copy, and two
 * `ALTER ROLE`s on it at once fail one of them ("tuple concurrently updated"), so whatever makes or narrows it during a
 * run (a fresh install's migrate, which ends in the runtime login's tail when LIBRARY_DB_APP_PASSWORD is set, and
 * runtime-role.int.test.ts) does it inside `oneWorkerAtATime`.
 */
import postgres from "postgres";

/** The copy of `template` that the worker with this pool id runs on. */
export function workerDatabase(template: string, poolId: number | string): string {
  return `${template}_w${poolId}`;
}

/** `url`, naming database `name` instead. */
export function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

/** The database `url` names. */
export function databaseOf(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
}

/** The login that may create databases and alter roles: the owner's URL when the suite runs as library_app. */
export function ownerUrl(env: Record<string, string | undefined> = process.env): string {
  const url = env.LIBRARY_TEST_OWNER_DATABASE_URL ?? env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL must be set to run integration tests");
  return url;
}

/**
 * Runs `fn` while no other worker runs anything under the same `key`: a session advisory lock held in the server's
 * maintenance database, which every worker shares (an advisory lock in a worker's own database would exclude nobody).
 */
export async function oneWorkerAtATime<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
  const sql = postgres(withDatabase(ownerUrl(), "postgres"), { max: 1, onnotice: () => {} });
  try {
    await sql`SELECT pg_advisory_lock(hashtext(${key}))`;
    return await fn();
  } finally {
    await sql.end();
  }
}

/** The lock every change to the cluster's `library_app` role takes during a run. */
export const RUNTIME_ROLE_LOCK = "library-test-runtime-role";

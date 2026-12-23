/**
 * Each worker has its own copy of the database, but the cluster's roles are shared: two `ALTER ROLE`s on
 * `library_app` at once fail one of them, so whatever makes or narrows it during a run does it inside
 * `oneWorkerAtATime`.
 */
import postgres from "postgres";

/** The copy of `template` that the worker with this pool id runs on. */
export function workerDatabase(template: string, poolId: number | string): string {
  return `${template}_w${poolId}`;
}

export function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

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
 * The lock is held in the server's maintenance database, which every worker shares: one in a worker's own
 * database would exclude nobody.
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

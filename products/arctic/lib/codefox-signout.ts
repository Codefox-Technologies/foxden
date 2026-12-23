import postgres, { type Sql } from "postgres";

/**
 * Arctic's sessions are JWTs with no row to delete, so Admin's sign-out lists the session's `sid` here, and
 * the proxy and the `jwt` callback refuse it. A yes is remembered for the life of the process (a listed `sid`
 * never signs in again); a no is asked every time. The proxy imports this, so it must stay small: its own
 * two-connection pool, opened on first use, never `lib/db.ts`.
 */
const globalForSignout = globalThis as unknown as { __arcticSignoutDb?: { url: string; sql: Sql } };

function db(): Sql | null {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) return null;
  const held = globalForSignout.__arcticSignoutDb;
  if (held?.url === url) return held.sql;
  const sql = postgres(url, { max: 2, onnotice: () => {} });
  globalForSignout.__arcticSignoutDb = { url, sql };
  return sql;
}

/** A session lives at most 30 days, so an older row guards nothing. */
const KEEP_DAYS = 31;
const SEEN_MAX = 5_000;
const seen = new Set<string>();

function remember(sid: string): void {
  if (seen.size >= SEEN_MAX) seen.clear();
  seen.add(sid);
}

/** False with no database. */
export async function codefoxSessionSignedOut(sid: string): Promise<boolean> {
  if (!sid) return false;
  if (seen.has(sid)) return true;
  const sql = db();
  if (!sql) return false;
  const [row] = await sql<{ sid: string }[]>`select sid from codefox_signed_out where sid = ${sid} limit 1`;
  if (row) remember(sid);
  return Boolean(row);
}

/** Also sweeps the rows no session can still carry. */
export async function recordCodefoxSignOut(sid: string): Promise<void> {
  const sql = db();
  if (!sql) throw new Error("codefox-signout: no database to record the sign-out in");
  await sql`insert into codefox_signed_out (sid) values (${sid}) on conflict (sid) do nothing`;
  await sql`delete from codefox_signed_out where signed_out_at < now() - make_interval(days => ${KEEP_DAYS})`;
  remember(sid);
}

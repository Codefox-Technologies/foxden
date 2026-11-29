import postgres, { type Sql } from "postgres";

/**
 * Suite sign-out for JWT sessions (amendment S3 of Admin's assertion contract). The den products delete the session
 * rows carrying Admin's `sid`; Arctic's sessions are JWTs with no row, so the `sid` is listed in
 * `codefox_signed_out` instead (`lib/schema.pg.sql`), by Admin's back channel
 * (`app/api/auth/codefox/backchannel-logout`), and a session carrying a listed `sid` is refused: by the proxy on
 * every page and API request, and by the `jwt` callback (`lib/session-refresh.ts`) wherever `auth()` is asked.
 *
 * A listed `sid` never signs in again (Admin gives the browser a new one after a sign-out), so a yes is remembered
 * for the life of the process; a no is asked every time, one primary-key read.
 *
 * The proxy imports this, so it stays small: a two-connection pool of its own (opened on first use, never at import,
 * so `next build` does not connect), not `lib/db.ts`, whose module reads the schema file and is `server-only`.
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

/** A session lives at most 30 days, so a row older than that guards nothing. */
const KEEP_DAYS = 31;
const SEEN_MAX = 5_000;
const seen = new Set<string>();

function remember(sid: string): void {
  if (seen.size >= SEEN_MAX) seen.clear();
  seen.add(sid);
}

/** Whether Admin has signed this suite session out. False with no database (nothing could have been recorded). */
export async function codefoxSessionSignedOut(sid: string): Promise<boolean> {
  if (!sid) return false;
  if (seen.has(sid)) return true;
  const sql = db();
  if (!sql) return false;
  const [row] = await sql<{ sid: string }[]>`select sid from codefox_signed_out where sid = ${sid} limit 1`;
  if (row) remember(sid);
  return Boolean(row);
}

/** Records Admin's sign-out of one suite session, and sweeps the rows no session can still carry. */
export async function recordCodefoxSignOut(sid: string): Promise<void> {
  const sql = db();
  if (!sql) throw new Error("codefox-signout: no database to record the sign-out in");
  await sql`insert into codefox_signed_out (sid) values (${sid}) on conflict (sid) do nothing`;
  await sql`delete from codefox_signed_out where signed_out_at < now() - make_interval(days => ${KEEP_DAYS})`;
  remember(sid);
}

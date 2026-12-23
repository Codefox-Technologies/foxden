import type { SQLWrapper } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import postgres from "postgres";
import { env } from "@/lib/config/env";
import type { PortalActor, PortalTx } from "./contract";
import { PORTAL_TABLES } from "./policy";

/**
 * The portal's only way to the database: its own pool, connected as `wl_portal`. Never the app's pool,
 * never a fallback to DATABASE_URL. Imports no core read and no wl_app pool.
 * Each read is one read-only, repeatable-read transaction, with the account and workspace SET LOCAL from
 * the portal session, never from a request. DISCARD ALL runs before the connection goes back to the pool.
 * Before the first read the pool proves its role (`proveRole`).
 */
const g = globalThis as unknown as { __sechuraPortalSql?: ReturnType<typeof postgres>; __sechuraPortalRole?: Promise<void> };

export class PortalUnavailable extends Error {}

function portalPool(): ReturnType<typeof postgres> {
  if (g.__sechuraPortalSql) return g.__sechuraPortalSql;
  const url = env().PORTAL_DATABASE_URL;
  if (!url) throw new PortalUnavailable("The portal has no database role: set PORTAL_DATABASE_URL (wl_portal).");
  // DISCARD ALL drops prepared statements server-side, and a pooled connection must not believe it still
  // holds one.
  const pool = postgres(url, { max: 5, idle_timeout: 30, connect_timeout: 10, prepare: false, onnotice: () => {} });
  // Exactly as the app's drizzle client reads them (lib/db/tx.ts toDate).
  const asText = (v: unknown) => v;
  for (const t of ["1184", "1082", "1083", "1114", "1182", "1185", "1115", "1231"]) {
    (pool.options.parsers as Record<string, unknown>)[t] = asText;
    (pool.options.serializers as Record<string, unknown>)[t] = asText;
  }
  return (g.__sechuraPortalSql = pool);
}

/**
 * Once per process, across every relation and every role:
 * - no superuser, CREATEROLE, CREATEDB, REPLICATION or BYPASSRLS;
 * - a member of no role, and able to SET ROLE to none, except wl_portal itself;
 * - nothing but SELECT, and only on PORTAL_TABLES.
 * Otherwise the pool is closed and the portal refuses to serve.
 */
function proveRole(pool: ReturnType<typeof postgres>): Promise<void> {
  return (g.__sechuraPortalRole ??= (async () => {
    const [r] = await pool<Array<{ u: string; attrs: boolean; roles: string[]; beyond: string[] }>>`
      SELECT current_user::text AS u,
             r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls AS attrs,
             ARRAY(SELECT o.rolname::text FROM pg_roles o
                   WHERE o.oid <> r.oid AND o.rolname <> 'wl_portal'
                     AND (pg_has_role(r.oid, o.oid, 'MEMBER') OR pg_has_role(r.oid, o.oid, 'SET'))
                   ORDER BY 1) AS roles,
             ARRAY(SELECT c.oid::regclass::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
                     AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_(toast|temp_)'
                     AND CASE
                       WHEN c.relkind = 'S' THEN has_sequence_privilege(c.oid, 'USAGE, SELECT, UPDATE')
                       WHEN n.nspname = 'public' AND c.relname = ANY(${[...PORTAL_TABLES]}::text[]) THEN
                         has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                         OR has_any_column_privilege(c.oid, 'INSERT, UPDATE, REFERENCES')
                       ELSE has_table_privilege(c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                         OR has_any_column_privilege(c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
                     END
                   ORDER BY 1 LIMIT 5) AS beyond
      FROM pg_roles r WHERE r.rolname = current_user`;
    if (!r || r.attrs || r.roles.length || r.beyond.length) {
      g.__sechuraPortalRole = undefined;
      if (g.__sechuraPortalSql === pool) g.__sechuraPortalSql = undefined;
      await pool.end({ timeout: 5 }).catch(() => {});
      const why = !r ? "it isn't a role" : r.attrs ? "it holds a role attribute" : r.roles.length ? `it can act as ${r.roles.join(", ")}` : `it can reach ${r.beyond.join(", ")}`;
      throw new PortalUnavailable(`The portal's database role (${r?.u ?? "unknown"}) can read beyond the portal projection (${why}); refusing to serve the portal.`);
    }
  })());
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * No statement the portal sends may change the account, the workspace, the role or the connection's state
 * mid-read. A pattern for the forms that do was bypassed by quoting, so instead:
 * - every statement goes over the extended protocol (never a second statement);
 * - it is SELECT or WITH;
 * - it names neither set_config nor pg_settings, no U&"…" name, and no function that runs SQL text (also
 * revoked by lib/db/roles.sql);
 * - after it, the connection must still read as the actor, or the result never reaches the caller.
 */
const QUERY = /^\s*\(*\s*(select|with)\b/i;
const NEVER = /set_config|pg_settings|u&|query_to_xml|ts_stat|ts_rewrite/i;
const IDENTITY_CHANGE = "A portal read can't change the account, workspace or role it reads as.";
/**
 * postgres.js sends a query with no parameters over the simple protocol unless told not to (an untyped
 * option).
 */
const EXTENDED = { simple: false } as postgres.UnsafeQueryOptions;
const dialect = new PgDialect();

/** The actor's account and workspace are set for this transaction only. */
export async function portalRead<T>(actor: PortalActor, fn: (tx: PortalTx) => Promise<T>): Promise<T> {
  if (actor?.kind !== "portal" || !UUID.test(actor.clientAccountId ?? "") || !UUID.test(actor.workspaceId ?? ""))
    throw new Error("withPortalRead needs a signed-in portal actor.");
  const pool = portalPool();
  await proveRole(pool);
  const conn = await pool.reserve();
  try {
    await conn.unsafe("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    try {
      await conn`SELECT set_config('app.client_account_id', ${actor.clientAccountId}, true), set_config('app.workspace_id', ${actor.workspaceId}, true)`;
      const tx = {
        execute: async (q: SQLWrapper | string) => {
          const { sql: text, params } = typeof q === "string" ? { sql: q, params: [] } : dialect.sqlToQuery(q.getSQL());
          if (!QUERY.test(text) || NEVER.test(text)) throw new Error(IDENTITY_CHANGE);
          const out = await conn.unsafe(text, params as never[], EXTENDED);
          const [me] = await conn<Array<{ role: boolean; a: string | null; w: string | null }>>`
            SELECT current_user = session_user AS role, current_setting('app.client_account_id', true) AS a,
                   current_setting('app.workspace_id', true) AS w`;
          if (!me?.role || me.a !== actor.clientAccountId || me.w !== actor.workspaceId) throw new Error(IDENTITY_CHANGE);
          return out;
        },
      } as unknown as PortalTx;
      const out = await fn(tx);
      await conn.unsafe("COMMIT");
      return out;
    } catch (e) {
      await conn.unsafe("ROLLBACK").catch(() => {});
      throw e;
    }
  } finally {
    await conn.unsafe("DISCARD ALL").catch(() => {});
    conn.release();
  }
}

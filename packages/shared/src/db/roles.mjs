/**
 * A product's runtime login, `<product>_app`. It owns nothing, so it cannot alter the schema, empty a table,
 * switch a trigger off or create in `public`.
 * - `ensureRoles`, the cluster half, needs `CREATEROLE`. On a shared server that is the product's owner, which
 * manages only the roles it made.
 * - `ensureGrants`, the database half, runs as that database's owner; nothing in it needs a superuser.
 * Both run after the migrations, every time: a role someone widened by hand is narrowed back, and a new table
 * reaches the role. A script, not a migration: the password belongs to the box.
 * No bare imports: it runs under plain `node` in images without shared's node_modules. The password is a bound
 * parameter quoted by the server (`format(%L)`), never in argv and never in a string built here.
 */

/** Never held by a product role: each reads or acts beyond the product's own database. */
export const FORBIDDEN_ROLES = Object.freeze([
  "pg_monitor",
  "pg_read_all_stats",
  "pg_read_all_data",
  "pg_write_all_data",
  "pg_signal_backend",
]);

/** The attributes only a role that holds one may change (Postgres 16 and later); a runtime role holds none. */
export const PRIVILEGED_ATTRIBUTES = Object.freeze(["SUPERUSER", "CREATEDB", "REPLICATION", "BYPASSRLS"]);

const NAME = /^[a-z_][a-z0-9_]{0,62}$/;
const PRODUCT = /^[a-z][a-z0-9_]{0,40}$/;
const TABLE_PRIVILEGES = new Set(["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]);
const COLUMN_PRIVILEGES = new Set(["SELECT", "INSERT", "UPDATE", "REFERENCES"]);

/** Postgres identifier quoting: always quoted, inner quotes doubled. */
export function quoteIdent(name) {
  if (typeof name !== "string" || name.length === 0 || name.includes("\0")) throw new Error("identifier refused");
  return `"${name.replaceAll('"', '""')}"`;
}

/**
 * The options both halves read, checked and defaulted from the product's id.
 *
 * @param {object} opts
 * @param {string} opts.product the product id, e.g. "cape"
 * @param {string} [opts.role] defaults to `<product>_app`
 * @param {string} [opts.passwordName] the variable the password comes from, named in refusals; defaults to
 *   `<PRODUCT>_DB_APP_PASSWORD`
 * @param {number} [opts.connectionLimit] required by `ensureRoles`: a positive integer, never unlimited
 * @param {boolean} [opts.temporary] grant `TEMPORARY` on the database (Cape: `CREATE TEMP TABLE` in reports-load)
 * @param {{ tables: string[], privileges: string[] }[]} [opts.revokes] taken back after the blanket grant on every
 *   run, for each named table that exists (Cape: its append-only logs and the migration ledger)
 * @param {string} [opts.truncateLike] a `LIKE` pattern; tables in `public` matching it get `TRUNCATE` (Cape's
 *   `report\_%` projections). Pass it as a JS string: `"report\\_%"`.
 * @param {{ table: string, columns: string[], privileges: string[] }[]} [opts.columnGrants] named columns given back
 *   after the revokes, for each named table that exists: a revoke of a table's privilege takes its column privileges
 *   with it, so a column the role may still change is granted after it (a table of rule versions: append-only but for
 *   the column that ends one).
 */
export function roleOptions(opts) {
  if (!opts || typeof opts !== "object") throw new Error("role options are required");
  const { product } = opts;
  if (typeof product !== "string" || !PRODUCT.test(product)) throw new Error("product id refused");
  const role = opts.role ?? `${product}_app`;
  if (!NAME.test(role)) throw new Error("runtime role name refused");
  if (FORBIDDEN_ROLES.includes(role) || role.startsWith("pg_")) throw new Error("runtime role name refused");
  const passwordName = opts.passwordName ?? `${product.toUpperCase()}_DB_APP_PASSWORD`;
  const revokes = (opts.revokes ?? []).map(({ tables, privileges }) => {
    if (!Array.isArray(tables) || tables.length === 0 || !tables.every(t => NAME.test(t))) {
      throw new Error("revoke table name refused");
    }
    if (!Array.isArray(privileges) || privileges.length === 0 || !privileges.every(p => TABLE_PRIVILEGES.has(p))) {
      throw new Error("revoke privilege refused");
    }
    return { tables: [...tables], privileges: [...privileges] };
  });
  if (opts.truncateLike !== undefined && (typeof opts.truncateLike !== "string" || opts.truncateLike.length === 0)) {
    throw new Error("truncateLike refused");
  }
  const columnGrants = (opts.columnGrants ?? []).map(({ table, columns, privileges }) => {
    if (typeof table !== "string" || !NAME.test(table)) throw new Error("column grant table name refused");
    if (!Array.isArray(columns) || columns.length === 0 || !columns.every(c => typeof c === "string" && NAME.test(c))) {
      throw new Error("column grant column name refused");
    }
    if (!Array.isArray(privileges) || privileges.length === 0 || !privileges.every(p => COLUMN_PRIVILEGES.has(p))) {
      throw new Error("column grant privilege refused");
    }
    return { table, columns: [...columns], privileges: [...privileges] };
  });
  return {
    product,
    role,
    passwordName,
    connectionLimit: opts.connectionLimit,
    temporary: opts.temporary === true,
    revokes,
    columnGrants,
    truncateLike: opts.truncateLike,
    // Roles are cluster-wide: two migrators racing on CREATE ROLE or one database's ACL would fail one of them. Never
    // change the key, or an old and a new migrator stop excluding each other.
    lock: `${product}-runtime-role`,
  };
}

/**
 * The cluster half's statements, without the password. Postgres 16 and later let only a role holding SUPERUSER,
 * CREATEDB, REPLICATION or BYPASSRLS name that attribute in `ALTER ROLE`, even to switch it off, while `CREATE
 * ROLE` takes the `NO` form. So a session that is not a superuser creates the role with every `NO`, later
 * re-asserts only what it may change, and refuses a role that holds one of the four.
 * @param {ReturnType<typeof roleOptions>} o
 * @param {{ exists: boolean, memberOf: string[], superuser?: boolean, held?: string[] }} state `superuser`:
 * whether this session is one (default true); `held`: which of the four the role holds now (read only when it is
 * not)
 */
export function roleStatements(o, { exists, memberOf, superuser = true, held = [] }) {
  const limit = o.connectionLimit;
  if (!Number.isInteger(limit) || limit < 1 || limit > 10000) {
    throw new Error("connectionLimit must be a positive integer (a runtime role is never unlimited)");
  }
  const r = quoteIdent(o.role);
  const narrowedByAnyone = `LOGIN NOCREATEROLE NOINHERIT CONNECTION LIMIT ${limit}`;
  const attrs = `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT ${limit}`;
  if (exists && !superuser) {
    const wide = held.filter(a => PRIVILEGED_ATTRIBUTES.includes(a));
    if (wide.length > 0) {
      throw new Error(`runtime role ${o.role} holds ${wide.join(", ")}, which only a superuser can take back`);
    }
  }
  return [
    `${exists ? "ALTER" : "CREATE"} ROLE ${r} ${exists && !superuser ? narrowedByAnyone : attrs}`,
    ...memberOf.filter(m => FORBIDDEN_ROLES.includes(m)).map(m => `REVOKE ${quoteIdent(m)} FROM ${r}`),
  ];
}

/**
 * The database half's statements, for the database the owner is connected to.
 *
 * @param {ReturnType<typeof roleOptions>} o
 * @param {{ database: string, existingTables: string[], truncateTables: string[] }} state
 */
export function grantStatements(o, { database, existingTables, truncateTables }) {
  const r = quoteIdent(o.role);
  const db = quoteIdent(database);
  const out = [
    // Nothing through PUBLIC. Re-asserted every run: database-level ACLs do not survive DROP / CREATE or a dump
    // restored without --create.
    `REVOKE CONNECT, TEMPORARY ON DATABASE ${db} FROM PUBLIC`,
    `GRANT CONNECT ON DATABASE ${db} TO ${r}`,
    o.temporary ? `GRANT TEMPORARY ON DATABASE ${db} TO ${r}` : `REVOKE TEMPORARY ON DATABASE ${db} FROM ${r}`,
    `REVOKE ALL ON SCHEMA public FROM PUBLIC`,
    `GRANT USAGE ON SCHEMA public TO ${r}`,
    `REVOKE CREATE ON SCHEMA public FROM ${r}`,
    `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${r}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${r}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${r}`,
    `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${r}`,
    // For what the owner (the login running this) creates later; the next run re-grants anyway.
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${r}`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${r}`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ${r}`,
  ];
  const existing = new Set(existingTables);
  for (const { tables, privileges } of o.revokes) {
    const present = tables.filter(t => existing.has(t));
    if (present.length === 0) continue;
    out.push(`REVOKE ${privileges.join(", ")} ON ${present.map(t => `public.${quoteIdent(t)}`).join(", ")} FROM ${r}`);
  }
  // After the revokes, which took every column privilege of their tables with them.
  for (const { table, columns, privileges } of o.columnGrants ?? []) {
    if (!existing.has(table)) continue;
    const cols = columns.map(quoteIdent).join(", ");
    out.push(`GRANT ${privileges.map(p => `${p} (${cols})`).join(", ")} ON public.${quoteIdent(table)} TO ${r}`);
  }
  for (const t of truncateTables) out.push(`GRANT TRUNCATE ON public.${quoteIdent(t)} TO ${r}`);
  return out;
}

/**
 * The cluster half: create or narrow back the runtime login. Run by a login with `CREATEROLE`.
 * @param {import("postgres").Sql} sql
 * @param {Parameters<typeof roleOptions>[0] & { password: string }} opts
 */
export async function ensureRoles(sql, opts) {
  const o = roleOptions(opts);
  const { password } = opts;
  if (typeof password !== "string" || password.length < 16) {
    throw new Error(`${o.passwordName} must be at least 16 characters`);
  }
  await sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${o.lock}))`;
    const [{ exists }] = await tx`SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${o.role}) AS exists`;
    const [{ superuser }] = await tx`SELECT rolsuper AS superuser FROM pg_roles WHERE rolname = current_user`;
    const memberOf = (await tx`
      SELECT g.rolname FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles u ON u.oid = m.member
      WHERE u.rolname = ${o.role}`).map(row => row.rolname);
    const held = (await tx`
      SELECT unnest(ARRAY[
        CASE WHEN rolsuper THEN 'SUPERUSER' END, CASE WHEN rolcreatedb THEN 'CREATEDB' END,
        CASE WHEN rolreplication THEN 'REPLICATION' END, CASE WHEN rolbypassrls THEN 'BYPASSRLS' END]) AS a
      FROM pg_roles WHERE rolname = ${o.role}`).map(row => row.a).filter(Boolean);
    for (const q of roleStatements(o, { exists, memberOf, superuser, held })) await tx.unsafe(q);
    const [{ q }] = await tx`SELECT format('ALTER ROLE %I PASSWORD %L', ${o.role}::text, ${password}::text) AS q`;
    await tx.unsafe(q);
  });
}

/**
 * The database half. Run as the database's owner, after its migrations and after `ensureRoles`.
 * @param {import("postgres").Sql} sql
 * @param {Parameters<typeof roleOptions>[0]} opts
 */
export async function ensureGrants(sql, opts) {
  const o = roleOptions(opts);
  await sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${o.lock}))`;
    const [{ exists, database }] = await tx`
      SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${o.role}) AS exists, current_database() AS database`;
    if (!exists) throw new Error(`role ${o.role} does not exist: run ensureRoles first`);
    const named = [...new Set([...o.revokes.flatMap(r => r.tables), ...o.columnGrants.map(g => g.table)])];
    const existingTables = named.length === 0 ? [] : (await tx`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = ANY(${named}::text[])`)
      .map(row => row.tablename);
    const truncateTables = o.truncateLike === undefined ? [] : (await tx`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE ${o.truncateLike}
      ORDER BY tablename`).map(row => row.tablename);
    for (const q of grantStatements(o, { database, existingTables, truncateTables })) await tx.unsafe(q);
  });
}

/**
 * Empty every table between integration tests, read from `pg_tables` instead
 * of a hand-kept list.
 *
 * Pampas, Cape, Culpeo (twice) and Corsac each named their tables in one long
 * `TRUNCATE`, and Cape's comment said what that costs: a table added to a
 * migration and forgotten in the list leaks rows into the next test, which
 * reads as a test that passes alone and fails in a suite. Library's e2e reset
 * already read the catalogue; this is that shape for everyone.
 *
 * What a product must NOT empty (its migration ledger, reference data a
 * migration seeded, an instance's settings row) is named in `keep`, so the
 * exception is the list somebody has to think about, not the rule.
 *
 * Only for a database `assertIntegrationDatabase` (`./db-guard.ts`) has
 * already vetted: this truncates everything it can see.
 */

/** The slice of a postgres.js `Sql` (or `TransactionSql`) this needs. */
export interface TruncateSql {
  unsafe(query: string, params?: unknown[]): PromiseLike<unknown>;
}

/** postgres.js exposes its resolved hosts here; a client that does not is checked by its caller's guard only. */
interface HostOptions {
  options?: { host?: readonly string[] | string };
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);
export interface TruncateRoot extends TruncateSql {
  begin<T>(fn: (tx: TruncateSql) => Promise<T>): PromiseLike<T>;
}

export interface TruncateAllOptions {
  /** Tables left as they are: the migration ledger, migration-seeded reference data. */
  keep?: readonly string[];
  /**
   * Runs first, in the same transaction: Cape's ledgers refuse TRUNCATE unless
   * the transaction says `set_config('cape.allow_ledger_truncate', 'on', true)`.
   */
  before?: (tx: TruncateSql) => Promise<void>;
  /** Runs last, in the same transaction: re-seed what a test world needs. */
  after?: (tx: TruncateSql) => Promise<void>;
  /** The schema to empty. `public` unless a product keeps its tables elsewhere. */
  schema?: string;
  /**
   * A client whose host this can see (postgres.js) must be loopback or a Unix socket, else this
   * refuses before it runs anything. Pass the process's `CI === "true"` here for ephemeral CI's
   * service containers; never set it by hand.
   */
  allowRemote?: boolean;
}

/** Throws when the client names a host that is neither loopback nor a Unix socket path. */
function assertLocalClient(sql: unknown, allowRemote: boolean | undefined): void {
  if (allowRemote) return;
  const raw = (sql as HostOptions).options?.host;
  const hosts = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw as string];
  const remote = hosts.filter((h) => !LOOPBACK.has(h) && !h.startsWith("/"));
  if (remote.length) throw new Error(`truncateAll refuses remote host ${remote.join(", ")}: point the test at a local database`);
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** The tables `truncateAll` would empty, for a test that pins the keep list. */
export async function tablesToTruncate(sql: TruncateSql, options: Pick<TruncateAllOptions, "keep" | "schema"> = {}): Promise<string[]> {
  const rows = (await sql.unsafe("select tablename from pg_tables where schemaname = $1 order by tablename", [
    options.schema ?? "public",
  ])) as Array<{ tablename: string }>;
  const keep = new Set(options.keep ?? []);
  return rows.map((r) => r.tablename).filter((t) => !keep.has(t));
}

/** `TRUNCATE` every table in the schema but `keep`, `RESTART IDENTITY CASCADE`, in one transaction. Returns what it emptied. */
export async function truncateAll(sql: TruncateRoot, options: TruncateAllOptions = {}): Promise<string[]> {
  assertLocalClient(sql, options.allowRemote);
  return sql.begin(async (tx) => {
    await options.before?.(tx);
    const tables = await tablesToTruncate(tx, options);
    const schema = quote(options.schema ?? "public");
    if (tables.length) {
      await tx.unsafe(`TRUNCATE ${tables.map((t) => `${schema}.${quote(t)}`).join(", ")} RESTART IDENTITY CASCADE`);
    }
    await options.after?.(tx);
    return tables;
  });
}

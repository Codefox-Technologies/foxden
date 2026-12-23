/**
 * Empties every table between integration tests, read from `pg_tables`, so a new table cannot be forgotten. What
 * must NOT be emptied is named in `keep`. Only for a database `assertIntegrationDatabase` has vetted: this
 * truncates everything it can see.
 */

/** The slice of a postgres.js `Sql` this needs. */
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
   * Runs first, in the same transaction: Cape's ledgers refuse TRUNCATE without
   * `set_config('cape.allow_ledger_truncate', 'on', true)`.
   */
  before?: (tx: TruncateSql) => Promise<void>;
  /** Runs last, in the same transaction: re-seed what a test world needs. */
  after?: (tx: TruncateSql) => Promise<void>;
  /** The schema to empty. `public` unless a product keeps its tables elsewhere. */
  schema?: string;
  /**
   * A client whose host this can see must be loopback or a Unix socket. Pass the process's `CI === "true"` for
   * ephemeral CI's service containers; never set it by hand.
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

/** Postgres's code for a deadlock it broke by cancelling one side. */
const DEADLOCK = "40P01";

/**
 * `RESTART IDENTITY CASCADE`, in one transaction. Returns what it emptied. A page the last test drew may still be
 * reading: when Postgres cancels the reset for that read, nothing was emptied, and it runs again.
 */
export async function truncateAll(sql: TruncateRoot, options: TruncateAllOptions = {}): Promise<string[]> {
  assertLocalClient(sql, options.allowRemote);
  const reset = () => sql.begin(async (tx) => {
    await options.before?.(tx);
    const tables = await tablesToTruncate(tx, options);
    const schema = quote(options.schema ?? "public");
    if (tables.length) {
      await tx.unsafe(`TRUNCATE ${tables.map((t) => `${schema}.${quote(t)}`).join(", ")} RESTART IDENTITY CASCADE`);
    }
    await options.after?.(tx);
    return tables;
  });
  for (let left = 2; ; left--) {
    try {
      return await reset();
    } catch (error) {
      if (left === 0 || (error as { code?: string }).code !== DEADLOCK) throw error;
    }
  }
}

/**
 * The per-process Postgres pool and its drizzle handle, which Cape, Corsac,
 * Pampas, Admin, Fennec, Library and Cloud each wrote out by hand: a pool
 * pinned to `globalThis` so Next's dev hot reload cannot leak connections, a
 * drizzle instance over it, and (Library's, the good shape) a `closeDb` for a
 * script's last line or a test file's teardown.
 *
 * **Dependency-free on purpose.** The product passes `connect` (its own
 * `postgres(...)` call) and `wrap` (its own `drizzle(sql, { schema })`), so
 * the driver and the ORM resolve from the product's `node_modules`, never this
 * package's (AGENTS.md, "optional peer deps resolve to the consumer's copy"),
 * and every pool setting stays written at the product's call site. Where a
 * product differs (Fennec's ten-minute idle timeout and no JIT, Cape's no JIT,
 * Library's silenced notices) the difference stays visible there; nothing
 * here supplies a default the product cannot see.
 */

/** The one thing this module asks of a pool: that it can be ended. */
export interface EndablePool {
  end(options?: { timeout?: number }): Promise<void>;
}

export interface PgClientOptions<S extends EndablePool, D> {
  /**
   * The product's name. The pool is kept on `globalThis` under `__<name>Sql`,
   * the key each product already used, so a running dev server keeps its pool
   * across the change.
   */
  name: string;
  /** Open the pool: `() => postgres(env().DATABASE_URL, { ... })`. Called once per process. */
  connect: () => S;
  /** The ORM over it: `(sql) => drizzle(sql, { schema })`. */
  wrap: (sql: S) => D;
}

export interface PgClient<S extends EndablePool, D> {
  sql: S;
  db: D;
  /** Ends the pool and forgets it, so the next `createPgClient` for this name opens a fresh one. */
  closeDb(): Promise<void>;
}

type Bag = Record<string, EndablePool | undefined>;

/** The pool for `name`, opened on first call and reused for the life of the process. */
export function createPgClient<S extends EndablePool, D>(options: PgClientOptions<S, D>): PgClient<S, D> {
  const bag = globalThis as unknown as Bag;
  const key = `__${options.name}Sql`;
  const sql = (bag[key] ??= options.connect()) as S;
  const db = options.wrap(sql);
  return {
    sql,
    db,
    async closeDb() {
      if (bag[key] === sql) bag[key] = undefined;
      await sql.end();
    },
  };
}

/**
 * A client opened on first use instead of at import, for a product whose
 * modules must load (and `next build` collect pages) with no database:
 * Library's `getDb()` / `pgClient()` shape. `closeDb` ends it; the next call
 * opens a fresh one.
 */
export function lazyPgClient<S extends EndablePool, D>(options: PgClientOptions<S, D>): {
  get(): PgClient<S, D>;
  closeDb(): Promise<void>;
} {
  let client: PgClient<S, D> | undefined;
  return {
    get: () => (client ??= createPgClient(options)),
    async closeDb() {
      const open = client;
      client = undefined;
      if (open) await open.closeDb();
      else {
        // Another module instance (Next can load one twice) opened it: end the shared pool all the same.
        const bag = globalThis as unknown as Bag;
        const key = `__${options.name}Sql`;
        const sql = bag[key];
        bag[key] = undefined;
        await sql?.end();
      }
    },
  };
}

/** A drizzle database's transaction handle: `TxOf<Db>` instead of `Parameters<Parameters<Db["transaction"]>[0]>[0]`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any method shape; only its first parameter is read
export type TxOf<D extends { transaction: (...args: any[]) => any }> = Parameters<
  Parameters<D["transaction"]>[0]
>[0];

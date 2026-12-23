/**
 * The per-process pool, pinned to `globalThis` so Next's dev hot reload cannot leak connections.
 * Dependency-free on purpose: the product passes `connect` and `wrap`, so the driver and ORM resolve from its own
 * `node_modules`, and every pool setting stays visible at its call site.
 */

/**
 * DB_POOL_MAX when it is a whole number of 1 or more, otherwise `fallback`. The suite container sets it small for
 * a product's second process, so all the pools fit inside one Postgres's connections. A typo is ignored, not
 * fatal.
 */
export function poolMax(fallback: number, env: Record<string, string | undefined> = process.env): number {
  const raw = env.DB_POOL_MAX?.trim();
  if (!raw || !/^[1-9][0-9]*$/.test(raw)) return fallback;
  return Number(raw);
}

/** A pool that can be ended. */
export interface EndablePool {
  end(options?: { timeout?: number }): Promise<void>;
}

export interface PgClientOptions<S extends EndablePool, D> {
  /** The product's name. The pool is kept on `globalThis` under `__<name>Sql`. */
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
 * Opened on first use instead of at import, for a product whose modules must load (and `next build` collect pages)
 * with no database. After `closeDb` the next call opens a fresh one.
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

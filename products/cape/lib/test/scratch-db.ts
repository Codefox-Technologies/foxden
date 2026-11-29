import postgres from "postgres";

/**
 * `CAPE_TEST_WORKERS=n` (cape-verify.yml): the integration suite runs n files at once instead of one, each worker on a
 * database of its own, as if it were alone. A test file spends most of its time waiting (on Postgres, a fake provider, a
 * timer), so one file at a time left a CI job's CPUs mostly idle. Unset, one file at a time on
 * DATABASE_URL, as before.
 */
export const testWorkers = (): number => Math.max(1, Math.floor(Number(process.env.CAPE_TEST_WORKERS)) || 1);

/** Worker `k`'s database: DATABASE_URL's own for the first, a copy of it named `<name>_w<k>` for every other. */
export function workerDatabase(url: string, k: number): string {
  if (k <= 1) return url;
  const u = new URL(url);
  u.pathname = `${u.pathname}_w${k}`;
  return u.toString();
}

/**
 * The integration config's globalSetup: before any worker starts, a copy of the migrated database for each worker past
 * the first, made by `CREATE DATABASE … TEMPLATE` (the schema, the reference rows and the grants inside it, in a moment,
 * with nothing migrated twice), and given the database-level grants the original has (`datacl` is not copied: without
 * this, cape_app would have TEMPORARY on a copy and not on the original). The workers read their URLs from the
 * originals kept here (`lib/test/int-setup.ts`). The copies are dropped when the run ends (a throwaway server keeps
 * them: `dropScratchDatabase`).
 */
export async function setup(): Promise<(() => Promise<void>) | void> {
  const n = testWorkers();
  if (n === 1) return;
  const ownerUrl = process.env.CAPE_TEST_OWNER_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!ownerUrl) throw new Error("DATABASE_URL must be set to run integration tests");
  process.env.CAPE_TEST_BASE_DATABASE_URL = process.env.DATABASE_URL;
  process.env.CAPE_TEST_BASE_OWNER_URL = process.env.CAPE_TEST_OWNER_DATABASE_URL ?? "";
  const base = decodeURIComponent(new URL(ownerUrl).pathname.slice(1));
  // From the maintenance database: a template cannot be copied while anyone is connected to it.
  const adminUrl = Object.assign(new URL(ownerUrl), { pathname: "/postgres" }).toString();
  const copies = Array.from({ length: n - 1 }, (_, i) => decodeURIComponent(new URL(workerDatabase(ownerUrl, i + 2)).pathname.slice(1)));
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    const [{ defaults }] = await admin<{ defaults: boolean }[]>`SELECT datacl IS NULL AS defaults FROM pg_database WHERE datname = ${base}`;
    for (const copy of copies) {
      await admin`DROP DATABASE IF EXISTS ${admin(copy)} WITH (FORCE)`;
      await admin`CREATE DATABASE ${admin(copy)} TEMPLATE ${admin(base)}`;
      if (defaults) continue; // the original keeps the defaults, and so does its copy
      await admin`REVOKE ALL ON DATABASE ${admin(copy)} FROM PUBLIC`;
      // The original's grants, each written out by the server (format's %I and quote_ident quote the names).
      const grants = await admin<{ statement: string }[]>`SELECT format('GRANT %s ON DATABASE %I TO %s', a.privilege_type, ${copy}::text,
        CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END) AS statement
        FROM pg_database d, aclexplode(d.datacl) a WHERE d.datname = ${base}`;
      for (const g of grants) await admin.unsafe(g.statement);
    }
  } finally { await admin.end(); }
  return async () => {
    for (const copy of copies) await dropScratchDatabase(postgres(adminUrl, { max: 1, onnotice: () => {} }), copy);
  };
}

/** How long a teardown waits for its scratch database to go before leaving the drop to the server. */
const DROP_WAIT_MS = 30_000;

/**
 * Drop a migration test's scratch database, then close the admin connection — without letting the server's checkpoint
 * fail the suite. DROP DATABASE waits for an immediate checkpoint (Postgres 16 `dropdb`), and on the shared test server
 * that checkpoint first waits for any spread one already running: one there synced ~580 000 files over 138 s while a
 * teardown waited, and the 60 s hook timed out (`report-facts-backfill.int.test.ts`). Nothing in the test needs
 * the drop to have finished, so past `DROP_WAIT_MS` the connection is closed and the server finishes the drop on its own
 * (a backend waiting on the checkpoint does not notice its client has gone until it next writes to it, by when the drop
 * has committed). Should it ever not finish, the next run's `beforeAll` drops it first.
 *
 * A server that keeps nothing across a crash (`fsync` off: cape-verify.yml's throwaway Postgres, discarded with the job)
 * is not asked to drop at all. Nothing reads the scratch database again, and on CI the drop's checkpoint cost each
 * migration file 20 to 30 s, stalling the other workers' tests while it ran. Any other server drops as before.
 */
export async function dropScratchDatabase(admin: postgres.Sql, name: string): Promise<void> {
  const [{ fsync }] = await admin<{ fsync: string }[]>`SELECT current_setting('fsync') AS fsync`;
  if (fsync === "off") return admin.end();
  const drop = admin`DROP DATABASE IF EXISTS ${admin(name)} WITH (FORCE)`.then(() => true as const);
  let timer: NodeJS.Timeout | undefined;
  const dropped = await Promise.race([drop, new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), DROP_WAIT_MS); })]);
  clearTimeout(timer);
  if (dropped) return admin.end();
  drop.catch(() => {}); // the connection is about to be closed under it
  console.warn(`scratch database ${name}: DROP still waiting on the server's checkpoint after ${DROP_WAIT_MS / 1000} s; left to finish there`);
  await admin.end({ timeout: 0 });
}

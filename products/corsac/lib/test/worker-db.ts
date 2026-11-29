import postgres from "postgres";

/**
 * `CORSAC_TEST_WORKERS=n` (corsac-verify.yml): the integration suite runs n files at once instead of one, each worker on
 * a database of its own, as if it were alone. Half of a file's time is loading its modules, and one file at a time left
 * a CI job's CPUs mostly idle. Unset, one file at a time on DATABASE_URL, as before. Cape's pattern
 * (products/cape/lib/test/scratch-db.ts).
 */
export const testWorkers = (): number => Math.max(1, Math.floor(Number(process.env.CORSAC_TEST_WORKERS)) || 1);

/** Worker `k`'s database: DATABASE_URL's own for the first, a copy of it named `<name>_w<k>` for every other. */
export function workerDatabase(url: string, k: number): string {
  if (k <= 1) return url;
  const u = new URL(url);
  u.pathname = `${u.pathname}_w${k}`;
  return u.toString();
}

/**
 * The integration config's globalSetup: before any worker starts, a copy of the migrated database for each worker past
 * the first, made by `CREATE DATABASE ... TEMPLATE` (the schema, the rows and every grant inside it, in a moment, with
 * nothing migrated twice), and given the database-level grants the original has. Those live in the cluster's catalogue
 * and a copy does not take them: without this, corsac_app would hold TEMPORARY on a copy (PUBLIC's default) and not on
 * the original. The workers read their URLs from the originals kept here (`lib/test/int-setup.ts`).
 *
 * The copies are left when the run ends, for a failure to be looked at; the next run drops and makes them again.
 */
export async function setup(): Promise<void> {
  const n = testWorkers();
  if (n === 1) return;
  const ownerUrl = process.env.CORSAC_TEST_OWNER_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!ownerUrl) throw new Error("DATABASE_URL must be set to run integration tests");
  process.env.CORSAC_TEST_BASE_DATABASE_URL = process.env.DATABASE_URL;
  process.env.CORSAC_TEST_BASE_OWNER_URL = process.env.CORSAC_TEST_OWNER_DATABASE_URL ?? "";
  const base = decodeURIComponent(new URL(ownerUrl).pathname.slice(1));
  // From the maintenance database: a template cannot be copied while anyone is connected to it.
  const adminUrl = Object.assign(new URL(ownerUrl), { pathname: "/postgres" }).toString();
  const copies = Array.from({ length: n - 1 }, (_, i) =>
    decodeURIComponent(new URL(workerDatabase(ownerUrl, i + 2)).pathname.slice(1)),
  );
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    const [{ defaults }] = await admin<{ defaults: boolean }[]>`
      SELECT datacl IS NULL AS defaults FROM pg_database WHERE datname = ${base}`;
    for (const copy of copies) {
      await admin`DROP DATABASE IF EXISTS ${admin(copy)} WITH (FORCE)`;
      await admin`CREATE DATABASE ${admin(copy)} TEMPLATE ${admin(base)}`;
      if (defaults) continue; // the original keeps the defaults, and so does its copy
      await admin`REVOKE ALL ON DATABASE ${admin(copy)} FROM PUBLIC`;
      // The original's grants, each written out by the server (format's %I and quote_ident quote the names).
      const grants = await admin<{ statement: string }[]>`
        SELECT format('GRANT %s ON DATABASE %I TO %s', a.privilege_type, ${copy}::text,
          CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END) AS statement
        FROM pg_database d, aclexplode(d.datacl) a WHERE d.datname = ${base}`;
      for (const g of grants) await admin.unsafe(g.statement);
    }
  } finally {
    await admin.end();
  }
}

import postgres from "postgres";

/**
 * `CORSAC_TEST_WORKERS=n`: n files at once, each worker on a database of its own. Unset, one file at a time on
 * DATABASE_URL.
 */
export const testWorkers = (): number => Math.max(1, Math.floor(Number(process.env.CORSAC_TEST_WORKERS)) || 1);

/** DATABASE_URL's own for the first, `<name>_w<k>` for every other. */
export function workerDatabase(url: string, k: number): string {
  if (k <= 1) return url;
  const u = new URL(url);
  u.pathname = `${u.pathname}_w${k}`;
  return u.toString();
}

/**
 * Copies the migrated database with `CREATE DATABASE ... TEMPLATE` and gives each copy the original's
 * database-level grants: they live in the cluster's catalogue and a copy does not take them, so corsac_app
 * would hold TEMPORARY there. The copies are left after the run, for a failure to be looked at.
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
      // format's %I and quote_ident quote the names.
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

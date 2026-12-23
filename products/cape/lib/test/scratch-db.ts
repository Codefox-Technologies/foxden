import postgres from "postgres";

export const testWorkers = (): number => Math.max(1, Math.floor(Number(process.env.CAPE_TEST_WORKERS)) || 1);

export function workerDatabase(url: string, k: number): string {
  if (k <= 1) return url;
  const u = new URL(url);
  u.pathname = `${u.pathname}_w${k}`;
  return u.toString();
}

/**
 * `CREATE DATABASE … TEMPLATE` does not copy database-level grants (`datacl`), so they are given again: without them
 * `cape_app` would differ on a copy.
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
      if (defaults) continue; // The original keeps the defaults, and so does its copy.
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

const DROP_WAIT_MS = 30_000;

/**
 * DROP DATABASE waits for a server checkpoint, which can outlast a hook's timeout, so past `DROP_WAIT_MS` the
 * connection is closed and the server finishes on its own. A throwaway server (`fsync` off) is not asked to drop at
 * all.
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

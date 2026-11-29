import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs module (it runs under bare node in the image, beside db-migrate.mjs); no types.
import { ensureRuntimeRole } from "../../scripts/runtime-role.mjs";

/**
 * Suite database plan §7.1 (M0a-ii): app and worker connect as `pampas_app`, a login that owns nothing.
 * `scripts/db-migrate.mjs` makes it (as the owner, after the migrations) when `PAMPAS_DB_APP_PASSWORD` is set. In the
 * `pampas_app` CI run DATABASE_URL is that login and the owner's URL is PAMPAS_TEST_OWNER_DATABASE_URL; otherwise
 * DATABASE_URL is the owner and this test makes the role itself.
 */
const ownerUrl = process.env.PAMPAS_TEST_OWNER_DATABASE_URL ?? process.env.DATABASE_URL!;
const password = process.env.PAMPAS_DB_APP_PASSWORD ?? "pampas-app-integration-test-password";
const appUrl = (() => {
  const u = new URL(ownerUrl);
  u.username = "pampas_app";
  u.password = password;
  return u.toString();
})();
let owner: postgres.Sql, app: postgres.Sql;

beforeAll(async () => {
  owner = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  await ensureRuntimeRole(owner, password);
  app = postgres(appUrl, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await app?.end();
  await owner?.end();
});

const refused = (q: Promise<unknown>) => expect(q).rejects.toMatchObject({ code: "42501" });

describe("pampas_app owns nothing", () => {
  it("is not a superuser, cannot create roles or databases, and has a connection limit", async () => {
    const [r] = await app`SELECT rolsuper, rolcreaterole, rolcreatedb, rolconnlimit FROM pg_roles WHERE rolname = current_user`;
    expect(r).toEqual({ rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolconnlimit: 30 });
  });
  it("reads and writes rows, and reads the migration ledger (healthz counts it)", async () => {
    await expect(app`SELECT current_user AS u`).resolves.toEqual([{ u: "pampas_app" }]);
    await expect(app`SELECT count(*)::int AS n FROM schema_migrations`).resolves.toHaveLength(1);
    await expect(app`SELECT count(*)::int AS n FROM users`).resolves.toHaveLength(1);
  });
  it("cannot TRUNCATE, ALTER or DROP a table, or create one in the schema", async () => {
    await refused(app`TRUNCATE users`);
    await refused(app`ALTER TABLE users ADD COLUMN probe int`);
    await refused(app`DROP TABLE users`);
    await refused(app`CREATE TABLE public.pampas_app_probe (x int)`);
  });
  it("writes nothing to the migration ledger", async () => {
    await refused(app`DELETE FROM schema_migrations WHERE name = 'no-such.sql'`);
    await refused(app`UPDATE schema_migrations SET name = name WHERE name = 'no-such.sql'`);
  });
  it("making it twice changes nothing, and a table a migration adds reaches it", async () => {
    await ensureRuntimeRole(owner, password);
    await owner`CREATE TABLE IF NOT EXISTS runtime_role_probe (x int)`;
    try {
      await expect(app`INSERT INTO runtime_role_probe VALUES (1) RETURNING x`).resolves.toEqual([{ x: 1 }]);
      await refused(app`TRUNCATE runtime_role_probe`);
    } finally {
      await owner`DROP TABLE runtime_role_probe`;
    }
  });
});

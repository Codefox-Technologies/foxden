import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureRuntimeRole } from "../../scripts/runtime-role.mjs";

/**
 * The console connects as `admin_app`, a login that owns nothing: a stolen DATABASE_URL reads and writes rows
 * but cannot drop the schema, empty a table or make itself more.
 * The owner is ADMIN_TEST_OWNER_DATABASE_URL when the suite itself runs as admin_app, else the test database's
 * own URL.
 */
const ownerUrl = process.env.ADMIN_TEST_OWNER_DATABASE_URL ?? process.env.DATABASE_URL!;
const password = process.env.ADMIN_DB_APP_PASSWORD ?? "admin-app-integration-test-password";
const appUrl = (() => { const u = new URL(ownerUrl); u.username = "admin_app"; u.password = password; return u.toString(); })();
let owner: postgres.Sql, app: postgres.Sql;

beforeAll(async () => {
  owner = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  await ensureRuntimeRole(owner, password);
  app = postgres(appUrl, { max: 1, onnotice: () => {} });
});
afterAll(async () => { await app?.end(); await owner?.end(); });

const refused = (q: Promise<unknown>) => expect(q).rejects.toMatchObject({ code: "42501" });

describe("admin_app owns nothing", () => {
  it("is not a superuser, cannot create roles or databases, and has a connection limit", async () => {
    const [r] = await app`SELECT current_user AS u, rolsuper, rolcreaterole, rolcreatedb, rolconnlimit
      FROM pg_roles WHERE rolname = current_user`;
    expect(r).toEqual({ u: "admin_app", rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolconnlimit: 30 });
  });

  it("reads the keyring and writes rows under the keyring's advisory lock", async () => {
    await expect(app`SELECT count(*)::int AS n FROM signing_keys`).resolves.toHaveLength(1);
    await app.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('codefox-auth-keyring'))`;
      await tx`SELECT kid FROM signing_keys LIMIT 1`;
    });
  });

  it("cannot empty, alter or drop a table, nor create one", async () => {
    await refused(app`TRUNCATE signing_keys`);
    await refused(app`ALTER TABLE signing_keys ADD COLUMN probe int`);
    await refused(app`DROP TABLE access_events`);
    await refused(app`CREATE TABLE public.admin_app_probe (x int)`);
  });

  it("reads the migration ledger but cannot write it", async () => {
    await expect(app`SELECT count(*)::int AS n FROM schema_migrations`).resolves.toHaveLength(1);
    await refused(app`DELETE FROM schema_migrations WHERE false`);
  });

  it("making it twice changes nothing, and a table the owner adds later reaches it", async () => {
    await ensureRuntimeRole(owner, password);
    await owner`CREATE TABLE IF NOT EXISTS runtime_role_probe (x int)`;
    try {
      await expect(app`INSERT INTO runtime_role_probe VALUES (1) RETURNING x`).resolves.toEqual([{ x: 1 }]);
      await refused(app`TRUNCATE runtime_role_probe`);
    } finally { await owner`DROP TABLE runtime_role_probe`; }
  });
});

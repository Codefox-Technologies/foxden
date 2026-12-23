import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureGrants, ensureRoles, FORBIDDEN_ROLES } from "../src/db/roles.mjs";
import { assertIntegrationDatabase } from "../src/testing/db-guard.ts";
// @ts-expect-error -- a plain .mjs module (it runs under bare node in Cape's image); no types.
import { CAPE_RUNTIME_ROLE, ensureRuntimeRole } from "../../../products/cape/scripts/runtime-role.mjs";

/**
 * Needs a disposable server and a SUPERUSER login in `TEST_DATABASE_URL` (database name marked test): it creates
 * and drops cluster-wide roles and three databases, all named `rt_*`. Alpha and Beta run the split: the cluster
 * half as the superuser, the database half as the database's non-superuser owner. Cape runs both as the owner
 * `POSTGRES_USER`.
 */
const rawUrl = process.env.TEST_DATABASE_URL;
if (!rawUrl) {
  console.warn("db-roles.int.test.ts skipped: set TEST_DATABASE_URL to a superuser URL on a disposable Postgres to run it");
}

const PASSWORD = "rt-integration-password-0123456789";
const products = {
  alpha: { product: "rt_alpha", connectionLimit: 7, db: "rt_alpha_test", owner: "rt_alpha_owner" },
  beta: { product: "rt_beta", connectionLimit: 9, db: "rt_beta_test", owner: "rt_beta_owner" },
};
const capeDb = "rt_cape_test";
const capeRole = "rt_cape_app";
// As on a shared server: both halves run as the owner, which holds CREATEROLE and nothing else, so no product
// container ever holds the server's superuser password.
const gamma = { product: "rt_gamma", connectionLimit: 5, db: "rt_gamma_test", owner: "rt_gamma_owner" };
const roles = ["rt_alpha_app", "rt_beta_app", "rt_cape_app", "rt_gamma_app", "rt_alpha_owner", "rt_beta_owner", "rt_gamma_owner"];
const databases = ["rt_alpha_test", "rt_beta_test", capeDb, gamma.db];

describe.skipIf(!rawUrl)("runtime roles on a shared server (roles.mjs)", () => {
  let admin: postgres.Sql;
  const opened: postgres.Sql[] = [];
  const urlFor = (user: string, password: string, db: string) => {
    const u = new URL(assertIntegrationDatabase({ NODE_ENV: "test", TEST_DATABASE_URL: rawUrl, CI: process.env.CI }));
    u.username = user;
    u.password = password;
    u.pathname = `/${db}`;
    return u.toString();
  };
  const connect = (user: string, password: string, db: string) => {
    const sql = postgres(urlFor(user, password, db), { max: 1, onnotice: () => {} });
    opened.push(sql);
    return sql;
  };
  const adminOn = (db: string) => {
    const u = new URL(rawUrl!);
    u.pathname = `/${db}`;
    const sql = postgres(u.toString(), { max: 1, onnotice: () => {} });
    opened.push(sql);
    return sql;
  };
  const refused = (q: Promise<unknown>) => expect(q).rejects.toMatchObject({ code: "42501" });

  async function dropAll() {
    for (const db of databases) await admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    for (const r of roles) await admin.unsafe(`DROP ROLE IF EXISTS ${r}`);
  }

  beforeAll(async () => {
    assertIntegrationDatabase({ NODE_ENV: "test", TEST_DATABASE_URL: rawUrl, CI: process.env.CI });
    admin = postgres(rawUrl!, { max: 1, onnotice: () => {} });
    const [me] = await admin`SELECT rolsuper AS superuser FROM pg_roles WHERE rolname = current_user`;
    if (!me?.superuser) throw new Error("TEST_DATABASE_URL must be a superuser login (this test creates roles and databases)");
    await dropAll();

    for (const p of Object.values(products)) {
      await admin.unsafe(`CREATE ROLE ${p.owner} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${PASSWORD}'`);
      await admin.unsafe(`CREATE DATABASE ${p.db} OWNER ${p.owner}`);
      const owner = connect(p.owner, PASSWORD, p.db);
      await owner`CREATE TABLE items (id serial PRIMARY KEY, v text)`;
      await ensureRoles(admin, { product: p.product, connectionLimit: p.connectionLimit, password: PASSWORD });
      await ensureGrants(owner, { product: p.product, connectionLimit: p.connectionLimit });
    }

    await admin.unsafe(`CREATE DATABASE ${capeDb}`);
    const capeOwner = adminOn(capeDb);
    await capeOwner.unsafe(`
      CREATE TABLE schema_migrations (name text PRIMARY KEY, checksum text NOT NULL);
      CREATE TABLE call_events (id text PRIMARY KEY, payload text);
      CREATE TABLE access_log (id serial PRIMARY KEY, subject text);
      CREATE TABLE report_days (d int);
      CREATE TABLE reportxprobe (d int);`);
    await ensureRuntimeRole(capeOwner, PASSWORD, capeRole);
  }, 60000);

  afterAll(async () => {
    for (const sql of opened) await sql.end();
    if (admin) {
      await dropAll();
      await admin.end();
    }
  }, 60000);

  it("each app role connects to its own database and is refused at its neighbour's", async () => {
    const alpha = connect("rt_alpha_app", PASSWORD, products.alpha.db);
    await expect(alpha`SELECT current_user AS u`).resolves.toEqual([{ u: "rt_alpha_app" }]);
    await refused(connect("rt_alpha_app", PASSWORD, products.beta.db)`SELECT 1`);
    await refused(connect("rt_beta_app", PASSWORD, products.alpha.db)`SELECT 1`);
    await refused(connect("rt_alpha_app", PASSWORD, capeDb)`SELECT 1`);
    await refused(connect(capeRole, PASSWORD, products.beta.db)`SELECT 1`);
  });

  it("no app role is a superuser or may create databases or roles, and each has its connection limit", async () => {
    const rows = await admin`
      SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolconnlimit FROM pg_roles
      WHERE rolname IN ('rt_alpha_app', 'rt_beta_app', ${capeRole}) ORDER BY rolname`;
    expect(rows).toEqual([
      { rolname: "rt_alpha_app", rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false, rolconnlimit: 7 },
      { rolname: "rt_beta_app", rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false, rolconnlimit: 9 },
      { rolname: capeRole, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false,
        rolconnlimit: CAPE_RUNTIME_ROLE.connectionLimit },
    ]);
  });

  it("an app role uses public but cannot create in it, and works rows created later by the owner", async () => {
    const alpha = connect("rt_alpha_app", PASSWORD, products.alpha.db);
    await expect(alpha`SELECT has_schema_privilege('public', 'USAGE') AS u`).resolves.toEqual([{ u: true }]);
    await expect(alpha`INSERT INTO items (v) VALUES ('x') RETURNING v`).resolves.toEqual([{ v: "x" }]);
    await refused(alpha`CREATE TABLE public.probe (x int)`);
    await refused(alpha`TRUNCATE items`);
    await refused(alpha`DROP TABLE items`);
    const owner = connect(products.alpha.owner, PASSWORD, products.alpha.db);
    await owner`CREATE TABLE later (id serial PRIMARY KEY)`;
    await expect(alpha`INSERT INTO later DEFAULT VALUES RETURNING id`).resolves.toEqual([{ id: 1 }]);
  });

  it("an owner with CREATEROLE alone runs both halves, again and again, and reaches no other product's role", async () => {
    await admin.unsafe(`CREATE ROLE ${gamma.owner} LOGIN NOSUPERUSER NOCREATEDB CREATEROLE PASSWORD '${PASSWORD}'`);
    await admin.unsafe(`CREATE DATABASE ${gamma.db} OWNER ${gamma.owner}`);
    const owner = connect(gamma.owner, PASSWORD, gamma.db);
    await owner`CREATE TABLE items (id serial PRIMARY KEY, v text)`;
    const opts = { product: gamma.product, connectionLimit: gamma.connectionLimit };
    // The second run is an ALTER ROLE, which Postgres 16+ refuses to a non-superuser naming NOSUPERUSER.
    for (let run = 0; run < 2; run += 1) {
      await ensureRoles(owner, { ...opts, password: PASSWORD });
      await ensureGrants(owner, opts);
    }
    const app = connect("rt_gamma_app", PASSWORD, gamma.db);
    await expect(app`INSERT INTO items (v) VALUES ('g') RETURNING v`).resolves.toEqual([{ v: "g" }]);
    await refused(connect("rt_gamma_app", PASSWORD, products.alpha.db)`SELECT 1`);
    await refused(owner.unsafe(`ALTER ROLE rt_alpha_app PASSWORD 'stolen-0123456789abcdef'`));
    await refused(owner.unsafe(`CREATE ROLE rt_gamma_wide CREATEDB`));
    const [row] = await admin`SELECT rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolconnlimit FROM pg_roles WHERE rolname = 'rt_gamma_app'`;
    expect(row).toEqual({ rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false, rolconnlimit: 5 });
  });

  it("an owner without superuser refuses a runtime role a superuser widened, instead of leaving it wide", async () => {
    await admin`ALTER ROLE rt_gamma_app CREATEDB`;
    const owner = connect(gamma.owner, PASSWORD, gamma.db);
    await expect(ensureRoles(owner, { product: gamma.product, connectionLimit: gamma.connectionLimit, password: PASSWORD }))
      .rejects.toThrow(/holds CREATEDB, which only a superuser can take back/);
    await ensureRoles(admin, { product: gamma.product, connectionLimit: gamma.connectionLimit, password: PASSWORD });
    const [row] = await admin`SELECT rolcreatedb FROM pg_roles WHERE rolname = 'rt_gamma_app'`;
    expect(row).toEqual({ rolcreatedb: false });
  });

  it("no product role holds a monitoring or bulk-data role, and one granted by hand is taken back", async () => {
    const held = () => admin`
      SELECT u.rolname AS member, g.rolname AS granted FROM pg_auth_members m
      JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles u ON u.oid = m.member
      WHERE u.rolname LIKE 'rt\\_%' AND g.rolname = ANY(${[...FORBIDDEN_ROLES]}::text[])`;
    await expect(held()).resolves.toEqual([]);
    await admin`GRANT pg_monitor, pg_read_all_data TO rt_alpha_app`;
    expect(await held()).toHaveLength(2);
    await ensureRoles(admin, { product: "rt_alpha", connectionLimit: 7, password: PASSWORD });
    await expect(held()).resolves.toEqual([]);
  });

  it("PUBLIC has neither CONNECT nor TEMPORARY on any product database", async () => {
    const rows = await admin`
      SELECT datname, has_database_privilege('public', datname, 'CONNECT') AS c,
        has_database_privilege('public', datname, 'TEMPORARY') AS t
      FROM pg_database WHERE datname = ANY(${databases}::text[]) ORDER BY datname`;
    expect(rows).toEqual(databases.slice().sort().map(datname => ({ datname, c: false, t: false })));
  });

  it("TEMPORARY only where granted: Cape has it, Alpha does not", async () => {
    const cape = connect(capeRole, PASSWORD, capeDb);
    await expect(cape.begin(tx => tx`CREATE TEMP TABLE g ON COMMIT DROP AS SELECT 1 AS x`)).resolves.toBeDefined();
    await refused(connect("rt_alpha_app", PASSWORD, products.alpha.db)`CREATE TEMP TABLE g (x int)`);
  });

  it("Cape's append-only revokes and its report_ TRUNCATE are honoured", async () => {
    const cape = connect(capeRole, PASSWORD, capeDb);
    await expect(cape`INSERT INTO call_events (id, payload) VALUES ('e1', '{}') RETURNING id`).resolves.toEqual([{ id: "e1" }]);
    await refused(cape`UPDATE call_events SET payload = 'x' WHERE id = 'e1'`);
    await refused(cape`DELETE FROM call_events WHERE id = 'e1'`);
    await expect(cape`INSERT INTO access_log (subject) VALUES ('s') RETURNING subject`).resolves.toEqual([{ subject: "s" }]);
    await refused(cape`UPDATE access_log SET subject = 'x'`);
    await refused(cape`DELETE FROM access_log`);
    await expect(cape`SELECT count(*)::int AS n FROM schema_migrations`).resolves.toEqual([{ n: 0 }]);
    await refused(cape`INSERT INTO schema_migrations (name, checksum) VALUES ('x', 'x')`);
    await expect(cape`TRUNCATE report_days`).resolves.toBeDefined();
    await refused(cape`TRUNCATE reportxprobe`);
  });

  it("a recreated database (a restore) is closed to PUBLIC again by the next ensureGrants", async () => {
    const p = products.beta;
    await admin.unsafe(`DROP DATABASE ${p.db} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${p.db} OWNER ${p.owner}`);
    const [before] = await admin`SELECT has_database_privilege('public', ${p.db}, 'CONNECT') AS c`;
    expect(before).toEqual({ c: true });
    await ensureGrants(connect(p.owner, PASSWORD, p.db), { product: p.product, connectionLimit: p.connectionLimit });
    const [after] = await admin`SELECT has_database_privilege('public', ${p.db}, 'CONNECT') AS c,
      has_database_privilege('public', ${p.db}, 'TEMPORARY') AS t`;
    expect(after).toEqual({ c: false, t: false });
    await refused(connect("rt_alpha_app", PASSWORD, p.db)`SELECT 1`);
    await expect(connect("rt_beta_app", PASSWORD, p.db)`SELECT 1 AS one`).resolves.toEqual([{ one: 1 }]);
  }, 30000); // DROP and CREATE DATABASE each checkpoint, which a busy shared CI server makes slow

  it("running both halves again changes nothing", async () => {
    const snapshot = () => admin`
      SELECT r.rolname, r.rolconnlimit, d.datname, d.datacl::text AS acl FROM pg_roles r, pg_database d
      WHERE r.rolname = 'rt_alpha_app' AND d.datname = ${products.alpha.db}`;
    const before = await snapshot();
    const owner = connect(products.alpha.owner, PASSWORD, products.alpha.db);
    const opts = { product: "rt_alpha", connectionLimit: 7 };
    await ensureRoles(admin, { ...opts, password: PASSWORD });
    await ensureGrants(owner, opts);
    await expect(snapshot()).resolves.toEqual(before);
  });
});

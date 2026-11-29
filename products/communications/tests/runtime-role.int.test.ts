import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COMMUNICATIONS_RUNTIME_ROLE, ensureRuntimeRole } from "@/scripts/runtime-role";
import { prepareTestDatabase, TEST_DATABASE_URL, TEST_OWNER_DATABASE_URL } from "./helpers/database";

/**
 * The runtime login (suite database plan §7.1): what `scripts/migrate.ts` makes after the migrations, made here as a
 * throwaway login beside the real one, through the owner. It reads and writes rows and nothing more.
 */
const role = "communications_rt_test";
const password = "communications-runtime-role-test-0123456789";

describe("the runtime login communications_app", () => {
  let owner: postgres.Sql;
  let app: postgres.Sql;

  beforeAll(async () => {
    await prepareTestDatabase();
    owner = postgres(TEST_OWNER_DATABASE_URL, { max: 1, onnotice: () => {} });
    await ensureRuntimeRole(owner, password, role);
    // Twice: idempotent, and a second run narrows back what a first one (or a hand) widened.
    await owner.unsafe(`ALTER ROLE ${role} CREATEDB`);
    await ensureRuntimeRole(owner, password, role);
    const url = new URL(TEST_OWNER_DATABASE_URL);
    url.username = role;
    url.password = password;
    app = postgres(url.toString(), { max: 1, onnotice: () => {} });
  });

  afterAll(async () => {
    await app?.end();
    if (owner) {
      await owner.unsafe(`DROP OWNED BY ${role}`);
      await owner.unsafe(`DROP ROLE IF EXISTS ${role}`);
      await owner.end();
    }
  });

  it("is a plain login with a connection limit, and owns nothing", async () => {
    const [r] = await owner`
      SELECT rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolconnlimit FROM pg_roles WHERE rolname = ${role}`;
    expect(r).toEqual({ rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false,
      rolconnlimit: COMMUNICATIONS_RUNTIME_ROLE.connectionLimit });
    const [{ owned }] = await owner`
      SELECT count(*)::int AS owned FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = ${role}`;
    expect(owned).toBe(0);
  });

  it("reads and writes rows", async () => {
    const slug = `rt-${Date.now()}`;
    const [inbox] = await app`insert into inboxes (id, name, slug) values (gen_random_uuid(), 'Runtime role', ${slug}) returning id`;
    await app`update inboxes set name = 'Runtime role, renamed' where id = ${inbox!.id}`;
    expect((await app`select name from inboxes where id = ${inbox!.id}`)[0]!.name).toBe("Runtime role, renamed");
    await app`delete from inboxes where id = ${inbox!.id}`;
  });

  it("cannot empty a table, change the schema, create in public or write the migration ledger", async () => {
    await expect(app`truncate table audit_events`).rejects.toThrow(/permission denied|must be owner/);
    await expect(app`alter table inboxes add column rt_test text`).rejects.toThrow(/must be owner/);
    await expect(app`create table rt_test (id int)`).rejects.toThrow(/permission denied/);
    await expect(app`insert into schema_migrations (name, checksum) values ('9999_rt_test.sql', 'x')`).rejects.toThrow(/permission denied/);
    // It still reads the ledger.
    expect((await app`select count(*)::int as n from schema_migrations`)[0]!.n).toBeGreaterThan(0);
  });

  it("when the suite runs as communications_app, it really is that login", async () => {
    if (TEST_DATABASE_URL === TEST_OWNER_DATABASE_URL) return;
    const suite = postgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {} });
    try {
      const [me] = await suite`SELECT current_user AS name, rolsuper FROM pg_roles WHERE rolname = current_user`;
      expect(me).toEqual({ name: "communications_app", rolsuper: false });
    } finally {
      await suite.end();
    }
  });
});

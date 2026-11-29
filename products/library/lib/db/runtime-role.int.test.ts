import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs module (it runs under bare node in the image, beside db-migrate.mjs); no types.
import { ensureRuntimeRole } from "../../scripts/runtime-role.mjs";
import { oneWorkerAtATime, RUNTIME_ROLE_LOCK } from "@/lib/test/worker-db";

/**
 * The app, the collab service and the extractor connect as `library_app` (docker-compose.deploy.yml), a login that owns
 * nothing: it cannot switch the versions and audit triggers off, empty a table or change the schema. What Library does
 * beyond plain rows still works as it: LISTEN / NOTIFY, session advisory locks, the purge setting and the search
 * function 0011 pinned to `public`. `scripts/db-migrate.mjs` makes it as the owner after the migrations.
 *
 * The owner is LIBRARY_TEST_OWNER_DATABASE_URL when the suite itself runs as library_app (library-verify.yml's
 * integration-as-library-app), else the test database's own URL.
 */
const ownerUrl = process.env.LIBRARY_TEST_OWNER_DATABASE_URL ?? process.env.DATABASE_URL!;
const password = process.env.LIBRARY_DB_APP_PASSWORD ?? "library-app-integration-test-password";
const appUrl = (() => { const u = new URL(ownerUrl); u.username = "library_app"; u.password = password; return u.toString(); })();
let owner: postgres.Sql, app: postgres.Sql;

beforeAll(async () => {
  owner = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  // The role is the cluster's, shared with every other worker's database (lib/test/worker-db.ts).
  await oneWorkerAtATime(RUNTIME_ROLE_LOCK, () => ensureRuntimeRole(owner, password));
  app = postgres(appUrl, { max: 2, onnotice: () => {} });
});
afterAll(async () => { await app?.end(); await owner?.end(); });

const refused = (q: Promise<unknown>) => expect(q).rejects.toMatchObject({ code: "42501" });

describe("library_app owns nothing", () => {
  it("is not a superuser, cannot create roles or databases, and has a connection limit", async () => {
    const [r] = await app`SELECT current_user AS u, rolsuper, rolcreaterole, rolcreatedb, rolconnlimit
      FROM pg_roles WHERE rolname = current_user`;
    expect(r).toEqual({ u: "library_app", rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolconnlimit: 60 });
  });

  it("cannot switch a guard trigger off, empty a table or change the schema", async () => {
    await refused(app`ALTER TABLE versions DISABLE TRIGGER versions_immutable_trg`);
    await refused(app`ALTER TABLE audit DISABLE TRIGGER audit_append_only_trg`);
    await refused(app`TRUNCATE audit`);
    await refused(app`DROP TABLE pages`);
    await refused(app`CREATE TABLE public.library_app_probe (x int)`);
  });

  it("reads the migration ledger but cannot write it", async () => {
    await expect(app`SELECT count(*)::int AS n FROM schema_migrations`).resolves.toHaveLength(1);
    await refused(app`DELETE FROM schema_migrations WHERE false`);
  });

  it("runs the search function, sets the purge switch and takes session advisory locks", async () => {
    const [d] = await app`SELECT library_search_document('Title', ARRAY['alias'], ARRAY['tag'], 'Heading', 'Body')::text AS v`;
    expect(d!.v).toContain("titl");
    await app.begin(async (tx) => { await tx`SET LOCAL library.purge = 'on'`; });
    const [l] = await app`SELECT pg_try_advisory_lock(hashtextextended('library-app-probe', 0)) AS held`;
    expect(l!.held).toBe(true);
    await app`SELECT pg_advisory_unlock(hashtextextended('library-app-probe', 0))`;
  });

  it("hears a NOTIFY on a channel it LISTENs to", async () => {
    let heard = "";
    const listening = await app.listen("library_app_probe", (payload) => { heard = payload; });
    await app`SELECT pg_notify('library_app_probe', 'hello')`;
    for (let i = 0; i < 50 && !heard; i++) await new Promise((r) => setTimeout(r, 20));
    await listening.unlisten();
    expect(heard).toBe("hello");
  });

  it("making it twice changes nothing, and a table the owner adds later reaches it", async () => {
    await oneWorkerAtATime(RUNTIME_ROLE_LOCK, () => ensureRuntimeRole(owner, password));
    await owner`CREATE TABLE IF NOT EXISTS runtime_role_probe (x int)`;
    try {
      await expect(app`INSERT INTO runtime_role_probe VALUES (1) RETURNING x`).resolves.toEqual([{ x: 1 }]);
      await refused(app`TRUNCATE runtime_role_probe`);
    } finally { await owner`DROP TABLE runtime_role_probe`; }
  });
});

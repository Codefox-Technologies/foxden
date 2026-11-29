import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs module (it runs under bare node in the image, beside db-migrate.mjs); no types.
import { ensureRuntimeRole } from "../../scripts/runtime-role.mjs";
import { runtimeRoleProblems } from "./runtime-role";

/**
 * Stage 11 P2: the app and the engine connect as `cape_app`, a login that owns nothing. The lease triggers (0004) and
 * the append-only ledgers (0035) are a guard only if the runtime cannot switch them off or empty the table around them:
 * an owner can `ALTER TABLE … DISABLE TRIGGER` and `TRUNCATE`. `scripts/db-migrate.mjs` makes the role (as the owner,
 * after the migrations) when `CAPE_DB_APP_PASSWORD` is set; the engine refuses to start in production as anything that
 * owns a table or may truncate one.
 */
const ownerUrl = process.env.CAPE_TEST_OWNER_DATABASE_URL ?? process.env.DATABASE_URL!;
const password = process.env.CAPE_DB_APP_PASSWORD ?? "cape-app-integration-test-password";
const appUrl = (() => { const u = new URL(ownerUrl); u.username = "cape_app"; u.password = password; return u.toString(); })();
let owner: postgres.Sql, app: postgres.Sql;

beforeAll(async () => {
  owner = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  await ensureRuntimeRole(owner, password);
  app = postgres(appUrl, { max: 1, onnotice: () => {} });
});
afterAll(async () => { await app?.end(); await owner?.end(); });

const refused = (q: Promise<unknown>) => expect(q).rejects.toMatchObject({ code: "42501" });

describe("stage 11 P2: cape_app owns nothing and cannot switch the guards off", () => {
  it("reads and writes rows", async () => {
    await expect(app`SELECT count(*)::int AS n FROM engine_leases`).resolves.toHaveLength(1);
    await expect(app`SELECT current_user AS u`).resolves.toEqual([{ u: "cape_app" }]);
  });
  it("cannot TRUNCATE a table", async () => { await refused(app`TRUNCATE engine_leases`); await refused(app`TRUNCATE call_events`); });
  it("may TRUNCATE the Reports projections, which the projector redraws that way", async () => {
    await expect(app`TRUNCATE report_days, report_slots`).resolves.toBeDefined();
  });
  it("cannot switch a lease trigger off", async () => {
    await refused(app`ALTER TABLE engine_leases DISABLE TRIGGER engine_leases_lifecycle_trg`);
  });
  it("cannot create a table in the schema", async () => { await refused(app`CREATE TABLE public.cape_app_probe (x int)`); });
  it("deleting lease history is still stopped by the 0004 trigger", async () => {
    await owner`INSERT INTO engine_leases (epoch, instance_identity, state, stopped_at)
      SELECT COALESCE(max(epoch), 0) + 1, 'runtime-role-test', 'stopped', now() FROM engine_leases`;
    await expect(app`DELETE FROM engine_leases WHERE instance_identity = 'runtime-role-test'`).rejects.toMatchObject({ code: "23514" });
  });
  it("making it twice changes nothing, and new tables reach it by default privileges", async () => {
    await ensureRuntimeRole(owner, password);
    await owner`CREATE TABLE IF NOT EXISTS runtime_role_probe (x int)`;
    try {
      await expect(app`INSERT INTO runtime_role_probe VALUES (1) RETURNING x`).resolves.toEqual([{ x: 1 }]);
      await refused(app`TRUNCATE runtime_role_probe`);
    } finally { await owner`DROP TABLE runtime_role_probe`; }
  });
});

describe("full review (database I1, security M2): the call log, the access log and the migration ledger are append-only", () => {
  // The log cannot be cleaned up after (that is the point), so each run's rows are its own; and a statement that should
  // be refused names no real row, so a regression shows as a failure here rather than as a damaged ledger.
  const run = Math.random().toString(36).slice(2, 10);
  const event = async (id: string) => { await owner`INSERT INTO call_events (id, type, payload, leader_epoch) VALUES (${id + run}, 'test.event', '{}', 1)`; };
  it("cape_app may add to the call log and the access log, and change or remove neither", async () => {
    await expect(app`INSERT INTO call_events (id, type, payload, leader_epoch) VALUES (${"evt_role2" + run}, 'test.event', '{}', 1)`).resolves.toBeDefined();
    await refused(app`UPDATE call_events SET payload = '{"x": 1}' WHERE id = 'evt_no_such'`);
    await refused(app`DELETE FROM call_events WHERE id = 'evt_no_such'`);
    await expect(app`INSERT INTO access_log (app, action, subject) VALUES ('fennec', 'test.read', 'test')`).resolves.toBeDefined();
    await refused(app`UPDATE access_log SET subject = 'x' WHERE id = -1`);
    await refused(app`DELETE FROM access_log WHERE id = -1`);
  });
  it("cape_app reads schema_migrations (the health check counts it) and writes nothing there", async () => {
    await expect(app`SELECT count(*)::int AS n FROM schema_migrations`).resolves.toHaveLength(1);
    await refused(app`UPDATE schema_migrations SET checksum = 'x' WHERE name = 'no-such.sql'`);
    await refused(app`DELETE FROM schema_migrations WHERE name = 'no-such.sql'`);
    await refused(app`INSERT INTO schema_migrations (name, checksum) SELECT '9999_x.sql', 'x' WHERE false`);
  });
  it("even the owner cannot rewrite, remove or empty either log without the tests' own hatch", async () => {
    await event("evt_role3");
    await expect(owner`UPDATE call_events SET payload = '{"x": 1}' WHERE id = ${"evt_role3" + run}`).rejects.toThrow(/append-only/);
    await expect(owner`DELETE FROM call_events WHERE id = ${"evt_role3" + run}`).rejects.toThrow(/append-only/);
    await owner`INSERT INTO access_log (app, action, subject) VALUES ('fennec', 'test.read', ${"role3" + run})`;
    await expect(owner`TRUNCATE call_events CASCADE`).rejects.toThrow(/append-only/);
    await expect(owner`UPDATE access_log SET detail = '{"x": 1}' WHERE subject = ${"role3" + run}`).rejects.toThrow(/append-only/);
    await expect(owner`TRUNCATE access_log`).rejects.toThrow(/append-only/);
  });
});

describe("full review (database M3): only tables named report_… are projections", () => {
  it("a table that merely starts with \"report\" gets no TRUNCATE, and the boot check sees one that has it", async () => {
    await owner`CREATE TABLE IF NOT EXISTS reportxprobe (x int)`;
    try {
      await ensureRuntimeRole(owner, password);
      await refused(app`TRUNCATE reportxprobe`);
      await owner`GRANT TRUNCATE ON reportxprobe TO cape_app`;
      expect(await runtimeRoleProblems(app)).toContain("truncate");
    } finally { await owner`DROP TABLE reportxprobe`; }
  });
});

describe("stage 11 P2: the engine's boot check", () => {
  it("refuses the owner", async () => {
    expect(await runtimeRoleProblems(owner)).toEqual(expect.arrayContaining(["owns_tables"]));
  });
  it("accepts cape_app", async () => {
    expect(await runtimeRoleProblems(app)).toEqual([]);
  });
  it("refuses a login that may change or remove the call log (database I1)", async () => {
    await owner`GRANT UPDATE ON call_events TO cape_app`;
    try { expect(await runtimeRoleProblems(app)).toEqual(["log_writable"]); }
    finally { await ensureRuntimeRole(owner, password); }
    await owner`GRANT DELETE ON access_log TO cape_app`;
    try { expect(await runtimeRoleProblems(app)).toEqual(["log_writable"]); }
    finally { await ensureRuntimeRole(owner, password); }
  });
});

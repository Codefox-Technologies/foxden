import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commentOnRecord } from "@/lib/core/card/comments";
import { withCommandTx } from "@/lib/db/tx";
import { adminSql } from "@/lib/test/db";
import { makeType } from "@/lib/test/factories";
import { PORTAL_COLUMNS, PORTAL_TABLES } from "../policy";
import { asPortal, drainJobs, endPortalSql, portalSql, readableColumns, rec, richWorld, sqlState, type Rich } from "./support";

/**
 * Read from the catalogue at run time, so a table, column, function, schema or policy a later migration
 * adds is covered without editing this file. Every statement runs AS wl_portal over its own connection,
 * with no app code in front of it.
 */

let w: Rich;
const SYSTEM = ["pg_catalog", "information_schema", "pg_toast"];

beforeAll(async () => {
  w = await richWorld();
  await makeType(w.seed, "late_type", "LTE"); // A rec_* made at runtime, after every migration
  const site = await rec(w, "sites", "Acme HQ", {}, w.a);
  const p = await rec(w, "catalogue", "Deep clean", { price: 100, listed: true }, null);
  const j = await rec(w, "jobs", "Acme job", { client_visible: true, notes: "n", site: [site], products: [p], hours: 2 }, w.a);
  await rec(w, "jobs", "Bolt job", { client_visible: true, notes: "bolt secret notes" }, w.b);
  await withCommandTx((tx) => commentOnRecord({ tx, actor: w.seed.admin }, { recordId: j, body: "for acme", visibility: "client" }));
  await drainJobs();
}, 180_000);
afterAll(async () => { await endPortalSql(); });

/** Every relation of the database outside the system schemas, with its kind. */
async function relations(): Promise<Array<{ schema: string; name: string; kind: string; oid: number }>> {
  return (await adminSql()`
    SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind, c.oid::int AS oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE NOT (n.nspname = ANY(${SYSTEM})) AND n.nspname NOT LIKE 'pg_temp%' AND n.nspname NOT LIKE 'pg_toast_temp%'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') ORDER BY 1, 2`) as never;
}
const q = (schema: string, name: string) => `"${schema}"."${name}"`;
const isProjection = (schema: string, name: string) => schema === "public" && (PORTAL_TABLES as readonly string[]).includes(name);

describe("every relation outside the projection fails on privileges (§6.10)", () => {
  it("SELECT fails 42501 on every table, view, materialised view and foreign table, every rec_* included, whatever the settings", async () => {
    const rels = (await relations()).filter((r) => r.kind !== "S" && !isProjection(r.schema, r.name));
    expect(rels.filter((r) => /^rec_[0-9a-f]{32}$/.test(r.name)).length).toBeGreaterThanOrEqual(5); // job, site, product, order, and late_type made at runtime
    expect(rels.length).toBeGreaterThan(100);
    for (const s of [{}, { account: w.a.id, workspace: w.seed.workspaceId }]) for (const r of rels) {
      const c = await sqlState(asPortal(s, (x) => x.unsafe(`SELECT 1 FROM ${q(r.schema, r.name)} LIMIT 1`)));
      expect([r.name, c]).toEqual([r.name, "42501"]);
    }
  });

  it("the catalogue agrees: no privilege of any kind, on any relation or any of its columns, outside the projection", async () => {
    const r = await adminSql()`
      SELECT n.nspname || '.' || c.relname AS rel, p.priv
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p(priv)
      WHERE NOT (n.nspname = ANY(${SYSTEM})) AND c.relkind IN ('r','p','v','m','f')
        AND NOT (n.nspname = 'public' AND c.relname = ANY(${[...PORTAL_TABLES]}))
        AND (has_table_privilege('wl_portal', c.oid, p.priv)
             OR (p.priv IN ('SELECT','INSERT','UPDATE','REFERENCES') AND has_any_column_privilege('wl_portal', c.oid, p.priv)))`;
    expect(r).toEqual([]);
    // Nor through PUBLIC: no relation anywhere outside the system schemas grants anything to PUBLIC.
    const pub = await adminSql()`
      SELECT n.nspname || '.' || c.relname AS rel FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace,
        LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
      WHERE NOT (n.nspname = ANY(${SYSTEM})) AND a.grantee = 0`;
    expect(pub).toEqual([]);
  });

  it("every sequence fails: nextval, setval and its own row; pg_sequence_last_value gives nothing", async () => {
    const seqs = (await relations()).filter((r) => r.kind === "S");
    expect(seqs.length).toBeGreaterThan(5);
    for (const s of seqs) for (const stmt of [
      `SELECT nextval('${q(s.schema, s.name)}')`, `SELECT setval('${q(s.schema, s.name)}', 1)`, `SELECT last_value FROM ${q(s.schema, s.name)}`,
    ]) expect([stmt, await sqlState(asPortal({}, (x) => x.unsafe(stmt)))]).toEqual([stmt, "42501"]);
    // Postgres 18 and newer answer this one with NULL where 17 refused it: no value either way.
    for (const s of seqs) {
      const [row] = await asPortal({}, (x) => x.unsafe(`SELECT pg_sequence_last_value('${q(s.schema, s.name)}'::regclass) AS value`));
      expect([s.name, row]).toEqual([s.name, { value: null }]);
    }
  });

  it("every column of a projection table outside the readable list fails, one by one; the readable list is exactly PJ's", async () => {
    const readable = await readableColumns();
    for (const t of ["portal_record", "portal_value", "portal_event_field"]) expect([t, [...(readable[t] ?? [])].sort()]).toEqual([t, [...PORTAL_COLUMNS[t]!].sort()]);
    const cols = await adminSql()`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ANY(${[...PORTAL_TABLES]})`;
    for (const c of cols) {
      const ok = (readable[c.table_name as string] ?? []).includes(c.column_name as string);
      const got = await sqlState(asPortal({ account: w.a.id, workspace: w.seed.workspaceId }, (x) => x.unsafe(`SELECT "${c.column_name}" FROM ${c.table_name} LIMIT 1`)));
      expect([c.table_name, c.column_name, got]).toEqual([c.table_name, c.column_name, ok ? "ok" : "42501"]);
    }
    // And the internal columns can't be reached sideways: not in a WHERE, an ORDER BY, a join or a whole-row reference.
    for (const stmt of [
      "SELECT record_id FROM portal_value WHERE source_set IS NOT NULL", "SELECT record_id FROM portal_record ORDER BY shown_since",
      "SELECT v.record_id FROM portal_value v JOIN portal_event_field e ON e.before_set = v.source_set",
      "SELECT row_to_json(r) FROM portal_record r", "SELECT count(*) FROM portal_event_field WHERE hidden",
      "SELECT record_id FROM portal_record WHERE record_version > 0", "SELECT max(updated_at) FROM portal_record",
    ]) expect([stmt, await sqlState(asPortal({ account: w.a.id, workspace: w.seed.workspaceId }, (x) => x.unsafe(stmt)))]).toEqual([stmt, "42501"]);
  });
});

describe("writes fail (§6.10: no write privilege anywhere)", () => {
  it("on every projection table: every DML, row locks, strong table locks, DDL, grants and policy changes", async () => {
    for (const t of PORTAL_TABLES) {
      const col = t === "portal_reference_grant" ? "source_board_id" : "board_id";
      for (const stmt of [
        `INSERT INTO ${t} DEFAULT VALUES`, `UPDATE ${t} SET ${col} = ${col}`, `DELETE FROM ${t}`, `TRUNCATE ${t}`,
        `SELECT 1 FROM ${t} FOR UPDATE`, `SELECT 1 FROM ${t} FOR NO KEY UPDATE`, `SELECT 1 FROM ${t} FOR SHARE`, `SELECT 1 FROM ${t} FOR KEY SHARE`,
        `LOCK TABLE ${t} IN ROW SHARE MODE`, `LOCK TABLE ${t} IN ROW EXCLUSIVE MODE`, `LOCK TABLE ${t} IN SHARE MODE`,
        `LOCK TABLE ${t} IN SHARE ROW EXCLUSIVE MODE`, `LOCK TABLE ${t} IN EXCLUSIVE MODE`, `LOCK TABLE ${t} IN ACCESS EXCLUSIVE MODE`,
        `ALTER TABLE ${t} DISABLE ROW LEVEL SECURITY`, `ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`, `DROP TABLE ${t}`,
        `CREATE INDEX lk_probe_idx ON ${t} (${col})`, `COMMENT ON TABLE ${t} IS 'x'`,
        `CREATE POLICY lk_probe ON ${t} FOR SELECT TO wl_portal USING (true)`, `DROP POLICY portal_read ON ${t}`,
        `ALTER POLICY portal_read ON ${t} USING (true)`, `ANALYZE ${t}`, `VACUUM ${t}`,
      ]) {
        const c = await sqlState(asPortal({ account: w.a.id, workspace: w.seed.workspaceId }, (x) => x.unsafe(stmt)));
        // The table is skipped with a warning: it must not be "ok" by doing work.
        if (/^(ANALYZE|VACUUM)/.test(stmt)) {
          const ok = await adminSql()`SELECT has_table_privilege('wl_portal', ${t}, 'MAINTAIN') AS m`;
          expect([stmt, ok[0]!.m]).toEqual([stmt, false]);
          continue;
        }
        expect([stmt, c]).toEqual([stmt, "42501"]);
      }
      // The catalogue must not move.
      await asPortal({}, (x) => x.unsafe(`GRANT SELECT, INSERT ON ${t} TO PUBLIC`)).catch(() => {});
      const acl = await adminSql()`SELECT count(*)::int AS n FROM pg_class c, LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
        WHERE c.oid = ${t}::regclass AND a.grantee = 0`;
      expect([t, acl[0]!.n]).toEqual([t, 0]);
    }
  });

  it("on every other relation an INSERT fails on privileges; nothing can be created anywhere (tables, views, functions, schemas, temp objects, large objects, extensions)", async () => {
    for (const r of (await relations()).filter((x) => ["r", "p"].includes(x.kind) && !isProjection(x.schema, x.name))) {
      expect([r.name, await sqlState(asPortal({}, (x) => x.unsafe(`INSERT INTO ${q(r.schema, r.name)} DEFAULT VALUES`)))]).toEqual([r.name, "42501"]);
    }
    for (const stmt of [
      "CREATE TABLE public.lk_probe (x int)", "CREATE TABLE lk_probe AS SELECT 1 AS x", "SELECT 1 AS x INTO lk_probe",
      "CREATE VIEW public.lk_probe AS SELECT 1", "CREATE FUNCTION public.lk_probe() RETURNS int LANGUAGE sql AS 'SELECT 1'",
      "CREATE SCHEMA lk_probe", "CREATE TEMP TABLE lk_probe (x int)", "CREATE TEMP VIEW lk_probe AS SELECT 1",
      "CREATE FUNCTION pg_temp.lk_probe() RETURNS int LANGUAGE sql AS 'SELECT 1'", "CREATE EXTENSION IF NOT EXISTS pg_trgm",
      "SELECT lo_from_bytea(0, 'x')", "SELECT lo_create(0)", "SELECT lo_creat(-1)", "SELECT lo_import('/etc/hostname')",
      "CREATE TYPE public.lk_probe AS (x int)", "CREATE SEQUENCE public.lk_probe",
    ]) expect([stmt, await sqlState(asPortal({}, (x) => x.unsafe(stmt)))]).toEqual([stmt, "42501"]);
    // The portal's own transaction (read-only) refuses a data-modifying CTE even where a grant would allow it.
    expect(await sqlState(asPortal({ account: w.a.id }, (x) => x.unsafe("WITH d AS (DELETE FROM portal_comment RETURNING 1) SELECT count(*) FROM d"), { readOnly: true }))).toBe("25006");
  });

  it("a large object the app wrote is unreadable", async () => {
    const [lo] = await withCommandTx(async (tx) => (await tx.execute(`SELECT lo_from_bytea(0, 'staff only'::bytea)::int AS oid` as never)) as unknown as Array<{ oid: number }>);
    try {
      for (const stmt of [`SELECT lo_get(${lo!.oid})`, `SELECT lo_open(${lo!.oid}, 262144)`]) expect([stmt, await sqlState(asPortal({}, (x) => x.unsafe(stmt)))]).toEqual([stmt, "42501"]);
    } finally {
      await adminSql().unsafe(`SELECT lo_unlink(${lo!.oid})`);
    }
  });
});

describe("EXECUTE (§6.10: revoked from PUBLIC; no SECURITY DEFINER)", () => {
  it("no function, procedure or aggregate outside pg_catalog is executable, in any schema; none anywhere is SECURITY DEFINER", async () => {
    const outside = await adminSql()`
      SELECT p.oid::regprocedure::text AS f, has_function_privilege('wl_portal', p.oid, 'EXECUTE') AS can
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE NOT (n.nspname = ANY(${SYSTEM}))`;
    expect(outside.length).toBeGreaterThan(5);
    expect(outside.filter((f) => f.can).map((f) => f.f)).toEqual([]);
    const definer = await adminSql()`SELECT p.oid::regprocedure::text AS f FROM pg_proc p WHERE p.prosecdef`;
    expect(definer.map((f) => f.f)).toEqual([]);
    // A call (not only the catalogue's word for it) fails too.
    expect(await sqlState(asPortal({}, (x) => x.unsafe("SELECT work_conv_number('1')")))).toBe("42501");
  });

  it("the built-in functions with a side effect a writer feels: locks, large objects, SQL text run by a function (PJ-4)", async () => {
    const r = await adminSql()`
      SELECT p.oid::regprocedure::text AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'pg_catalog' AND has_function_privilege('wl_portal', p.oid, 'EXECUTE') AND (
        p.proname ~ '^pg_(try_)?advisory_(xact_)?lock(_shared)?$' OR p.proname IN ('lo_creat', 'lo_create', 'lo_from_bytea', 'lo_import', 'lo_export',
          'query_to_xml', 'query_to_xmlschema', 'query_to_xml_and_xmlschema', 'cursor_to_xml', 'cursor_to_xmlschema', 'ts_stat',
          'pg_read_file', 'pg_read_binary_file', 'pg_ls_dir', 'pg_stat_file', 'pg_reload_conf', 'pg_rotate_logfile', 'pg_switch_wal',
          'pg_create_restore_point', 'pg_stat_reset', 'pg_stat_reset_shared', 'pg_replication_origin_create'))`;
    expect(r.map((x) => x.f)).toEqual([]);
  });

  // Four of PUBLIC's defaults act beyond the portal's own read, even in a read-only transaction:
  // pg_logical_emit_message writes WAL (a way to fill the disk), pg_notify wakes the app's listeners,
  // pg_terminate_backend and pg_cancel_backend end other clients' reads. lib/db/roles.sql revokes them and
  // sets a role-level statement_timeout.
  it("LK-3: wl_portal can't write WAL, wake the app's listeners or end other portal connections", async () => {
    const r = await adminSql()`
      SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'pg_catalog' AND p.proname IN ('pg_logical_emit_message', 'pg_notify', 'pg_terminate_backend', 'pg_cancel_backend')
        AND has_function_privilege('wl_portal', p.oid, 'EXECUTE') ORDER BY 1`;
    expect(r.map((x) => x.proname)).toEqual([]);
    const role = await adminSql()`SELECT rolconfig FROM pg_roles WHERE rolname = 'wl_portal'`;
    expect(String(role[0]!.rolconfig ?? "")).toMatch(/statement_timeout=/);
  });
});

describe("the role itself", () => {
  it("wl_portal holds no attribute, belongs to no role (predefined ones included) and can become no other", async () => {
    const [r] = await adminSql()`SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication, rolinherit FROM pg_roles WHERE rolname = 'wl_portal'`;
    expect([r!.rolsuper, r!.rolbypassrls, r!.rolcreatedb, r!.rolcreaterole, r!.rolreplication]).toEqual([false, false, false, false, false]);
    expect(await adminSql()`SELECT pg_get_userbyid(roleid) AS r FROM pg_auth_members WHERE member = 'wl_portal'::regrole`).toEqual([]);
    expect(await adminSql()`SELECT pg_get_userbyid(member) AS m FROM pg_auth_members WHERE roleid = 'wl_portal'::regrole`).toEqual([]);
    const reach = await adminSql()`SELECT rolname FROM pg_roles WHERE rolname <> 'wl_portal' AND (pg_has_role('wl_portal', oid, 'MEMBER') OR pg_has_role('wl_portal', oid, 'SET'))`;
    expect(reach).toEqual([]);
    for (const other of ["wl_app", "wl_owner", "wl_ddl", "postgres", "pg_read_all_data"])
      expect([other, await sqlState(asPortal({}, (x) => x.unsafe(`SET LOCAL ROLE ${other}`)))]).toEqual([other, "42501"]);
    expect(await sqlState(asPortal({}, (x) => x.unsafe("SET LOCAL SESSION AUTHORIZATION wl_app")))).toBe("42501");
  });

  it("no schema it can create in, no CREATE or TEMPORARY on the database; usage on public alone", async () => {
    const s = await adminSql()`
      SELECT nspname, has_schema_privilege('wl_portal', oid, 'CREATE') AS c, has_schema_privilege('wl_portal', oid, 'USAGE') AS u FROM pg_namespace
      WHERE NOT (nspname = ANY(${SYSTEM})) AND nspname NOT LIKE 'pg_temp%' AND nspname NOT LIKE 'pg_toast_temp%' ORDER BY 1`;
    expect(s.filter((x) => x.c).map((x) => x.nspname)).toEqual([]);
    expect(s.filter((x) => x.u).map((x) => x.nspname)).toEqual(["public"]);
    const [d] = await adminSql()`SELECT has_database_privilege('wl_portal', current_database(), 'CREATE') AS c, has_database_privilege('wl_portal', current_database(), 'TEMPORARY') AS t`;
    expect([d!.c, d!.t]).toEqual([false, false]);
  });

  it("nothing presets an account or a workspace for a new connection: no role or database default, and the role can't set one", async () => {
    const r = await adminSql()`SELECT setdatabase, setrole, setconfig FROM pg_db_role_setting WHERE array_to_string(setconfig, ',') ~ 'app\\.'`;
    expect(r).toEqual([]);
    expect(await sqlState(portalSql().unsafe(`ALTER ROLE wl_portal SET app.client_account_id = '${w.b.id}'`))).toBe("42501");
    expect(await sqlState(portalSql().unsafe(`ALTER DATABASE ${(await adminSql()`SELECT current_database() AS d`)[0]!.d} SET app.client_account_id = '${w.b.id}'`))).toBe("42501");
    // A fresh connection with no setting reads no account row.
    const fresh = postgres(process.env.PORTAL_DATABASE_URL!, { max: 1, prepare: false, onnotice: () => {} });
    try {
      const [x] = await fresh`SELECT current_setting('app.client_account_id', true) AS a, (SELECT count(*)::int FROM portal_comment) AS n`;
      expect([x!.a ?? "", x!.n]).toEqual(["", 0]);
    } finally { await fresh.end({ timeout: 5 }); }
  });
});

describe("the policies (rulings 43, 78)", () => {
  it("every relation wl_portal can read has row security enabled and forced, and exactly one policy applying to it: portal_read, permissive, SELECT only", async () => {
    const r = await adminSql()`
      SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
             array(SELECT p.polname || ':' || p.polcmd::text || ':' || p.polpermissive::text FROM pg_policy p
                   WHERE p.polrelid = c.oid AND ('wl_portal'::regrole = ANY(p.polroles) OR 0::oid = ANY(p.polroles)) ORDER BY 1) AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f') AND has_any_column_privilege('wl_portal', c.oid, 'SELECT') ORDER BY 1`;
    expect(r.map((x) => x.relname).sort()).toEqual([...PORTAL_TABLES].sort());
    for (const t of r) expect([t.relname, t.rls, t.forced, t.policies]).toEqual([t.relname, true, true, ["portal_read:r:true"]]);
    // No policy anywhere in the schema applies to PUBLIC (it would reach wl_portal on any table it is later granted).
    expect(await adminSql()`SELECT polname, polrelid::regclass::text AS t FROM pg_policy WHERE 0::oid = ANY(polroles)`).toEqual([]);
  });

  it("each data table's policy matches its own account column against the setting and its board's live generation; the leaves match the workspace", async () => {
    const r = await adminSql()`
      SELECT c.relname, pg_get_expr(p.polqual, p.polrelid) AS qual FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
      WHERE p.polname = 'portal_read' ORDER BY 1`;
    const qual = Object.fromEntries(r.map((x) => [x.relname as string, (x.qual as string).replace(/\s+/g, " ")]));
    for (const t of ["portal_generation", "portal_board", "portal_field"]) {
      expect(qual[t]).toContain("current_setting('app.workspace_id'::text, true)");
      expect(qual[t]).toContain("NULLIF");
    }
    for (const t of ["portal_record", "portal_value", "portal_link", "portal_reference_grant", "portal_event_field", "portal_comment"]) {
      expect(qual[t]).toContain("client_account_id = (NULLIF(current_setting('app.client_account_id'::text, true), ''::text))::uuid");
      expect(qual[t]).toMatch(/generation = \( SELECT g\.live FROM portal_generation g/);
      expect(qual[t]).not.toMatch(/\bOR true\b|USING \(true\)/);
    }
    expect(qual.portal_event_field).toContain("NOT hidden");
  });

  it("the policy graph, every policy of every role, read from pg_depend: acyclic; wl_portal's at most two hops, only into the leaf and the grants; no policy calls a function of ours", async () => {
    const edges = await adminSql()`
      SELECT DISTINCT c.relname AS t, x.relname AS ref FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
      JOIN pg_depend d ON d.classid = 'pg_policy'::regclass AND d.objid = p.oid AND d.refclassid = 'pg_class'::regclass AND d.refobjid <> p.polrelid
      JOIN pg_class x ON x.oid = d.refobjid`;
    const graph = new Map<string, string[]>();
    for (const e of edges) graph.set(e.t as string, [...(graph.get(e.t as string) ?? []), e.ref as string]);
    const depth = (t: string, path: string[] = []): number => {
      if (path.includes(t)) throw new Error(`policy cycle: ${[...path, t].join(" → ")}`);
      return Math.max(0, ...(graph.get(t) ?? []).map((u) => 1 + depth(u, [...path, t])));
    };
    for (const t of graph.keys()) depth(t);
    for (const t of PORTAL_TABLES) {
      expect([t, depth(t) <= 2]).toEqual([t, true]);
      for (const u of graph.get(t) ?? []) expect([t, u, ["portal_generation", "portal_reference_grant"].includes(u)]).toEqual([t, u, true]);
    }
    expect(graph.get("portal_reference_grant") ?? []).toEqual(["portal_generation"]);
    for (const leaf of ["portal_generation", "portal_board", "portal_field"]) expect(graph.get(leaf) ?? []).toEqual([]);
    const fns = await adminSql()`
      SELECT DISTINCT pr.oid::regprocedure::text AS f FROM pg_policy p
      JOIN pg_depend d ON d.classid = 'pg_policy'::regclass AND d.objid = p.oid AND d.refclassid = 'pg_proc'::regclass
      JOIN pg_proc pr ON pr.oid = d.refobjid JOIN pg_namespace n ON n.oid = pr.pronamespace WHERE n.nspname <> 'pg_catalog'`;
    expect(fns).toEqual([]);
  });
});

describe("side channels the catalogue offers", () => {
  it("statistics of the projection (most common values!) are hidden from a role row security applies to", async () => {
    await adminSql().unsafe(`ANALYZE ${PORTAL_TABLES.join(", ")}`);
    const n = await asPortal({ account: w.a.id, workspace: w.seed.workspaceId }, (x) => x`
      SELECT (SELECT count(*)::int FROM pg_stats WHERE schemaname = 'public' AND tablename LIKE 'portal\\_%')
           + (SELECT count(*)::int FROM pg_stats_ext WHERE schemaname = 'public') AS n`);
    expect(n[0]!.n).toBe(0);
  });

  it("another role's query text in pg_stat_activity is hidden", async () => {
    const marker = `lk_marker_${Date.now()}`;
    const app = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      const slow = app.unsafe(`SELECT '${marker}' AS m, pg_sleep(1.5)`);
      await new Promise((r) => setTimeout(r, 400));
      const seen = await asPortal({}, (x) => x`SELECT usename, query FROM pg_stat_activity WHERE usename = 'wl_app'`);
      expect(seen.length).toBeGreaterThan(0);
      expect(JSON.stringify(seen)).not.toContain(marker);
      await slow;
    } finally { await app.end({ timeout: 5 }); }
  });

  it("no error oracle: a predicate that fails on another account's row never runs on it (row security first)", async () => {
    // Bolt's job title is "Bolt job". If Acme's predicate were evaluated on Bolt's row, 1/0 would raise.
    for (const t of ["portal_record"]) {
      const c = await sqlState(asPortal({ account: w.a.id, workspace: w.seed.workspaceId }, (x) => x.unsafe(
        `SELECT count(*) FROM ${t} WHERE 1 / (CASE WHEN title = 'Bolt job' THEN 0 ELSE 1 END) = 1`)));
      expect(c).toBe("ok");
    }
    const v = await sqlState(asPortal({ account: w.a.id, workspace: w.seed.workspaceId }, (x) => x.unsafe(
      `SELECT count(*) FROM portal_value WHERE 1 / (CASE WHEN v_text LIKE '%bolt secret%' THEN 0 ELSE 1 END) = 1`)));
    expect(v).toBe("ok");
    // So its error says nothing either.
    for (const where of ["title = 'Bolt job'", "title = 'no such title'"])
      expect(await sqlState(asPortal({ account: "garbage", workspace: w.seed.workspaceId }, (x) => x.unsafe(`SELECT count(*) FROM portal_record WHERE ${where}`)))).toBe("22P02");
  });
});

/**
 * Named, so the catalogue checks above can't pass by not reaching them. wl_app gets its rights through
 * 0039's default privileges and wl_portal none. A table that copies record content also gets 0039's forced
 * row-level security.
 */
const PHASE5 = [
  "ai_setting", "ai_call", "ai_quota", "automation_ai_external_send", // 0047
  "agent_webhook", "agent_webhook_delivery", // 0051
  "ai_value", "ai_value_event", // 0056
  "ai_email_draft", "ai_value_mark", // 0057
  "ai_refusal_count", // 0059
] as const;
const PHASE5_CONTENT = ["ai_email_draft"] as const;
const PRIVS = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"] as const;

describe("Join-P5: the AI and agent tables (seam note 9)", () => {
  it("every one exists, wl_portal holds nothing on any of them (nor on a column), and its SELECT fails 42501", async () => {
    const found = (await relations()).filter((r) => r.schema === "public" && (PHASE5 as readonly string[]).includes(r.name)).map((r) => r.name);
    expect(found.sort()).toEqual([...PHASE5].sort());
    for (const t of PHASE5) {
      const r = await adminSql()`
        SELECT p.priv FROM unnest(${[...PRIVS]}::text[]) AS p(priv)
        WHERE has_table_privilege('wl_portal', ${t}::regclass, p.priv)
           OR (p.priv IN ('SELECT','INSERT','UPDATE','REFERENCES') AND has_any_column_privilege('wl_portal', ${t}::regclass, p.priv))`;
      expect([t, r.map((x) => x.priv)]).toEqual([t, []]);
      for (const s of [{}, { account: w.a.id, workspace: w.seed.workspaceId }])
        expect([t, await sqlState(asPortal(s, (x) => x.unsafe(`SELECT 1 FROM public.${t} LIMIT 1`)))]).toEqual([t, "42501"]);
    }
  });

  it("wl_app reads and writes each one (SELECT, INSERT, UPDATE, DELETE) and owns none; nothing more", async () => {
    for (const t of PHASE5) {
      const r = await adminSql()`
        SELECT p.priv, has_table_privilege('wl_app', ${t}::regclass, p.priv) AS has FROM unnest(${[...PRIVS]}::text[]) AS p(priv)`;
      const held = r.filter((x) => x.has).map((x) => x.priv).sort();
      expect([t, held]).toEqual([t, ["DELETE", "INSERT", "SELECT", "UPDATE"]]);
      const owner = await adminSql()`SELECT pg_get_userbyid(relowner) AS o FROM pg_class WHERE oid = ${t}::regclass`;
      expect([t, owner[0]!.o]).toEqual([t, "wl_owner"]);
    }
  });

  it("a table that copies record content has forced row-level security with the app's permissive policy (0039's rule)", async () => {
    const r = await adminSql()`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
             EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'wl_app_all') AS app_policy,
             EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND 'wl_portal'::regrole = ANY (p.polroles)) AS portal_policy
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY(${[...PHASE5_CONTENT]})`;
    expect(r.map((t) => [t.relname, t.relrowsecurity, t.relforcerowsecurity, t.app_policy, t.portal_policy]))
      .toEqual(PHASE5_CONTENT.map((t) => [t, true, true, true, false]));
  });
});

/**
 * Named the same way. None copies record content, so none needs forced row security. The two append-only
 * records refuse the app's UPDATE and DELETE in their triggers, not by grant, so their purge jobs can open
 * them.
 */
const PHASE6 = [
  "member_invitation", // 0052 (CZ)
  "oauth_client", "oauth_auth_code", "mcp_call_out", "mcp_directive_cursor", "mcp_disabled_keys", "mcp_disabled_identities",
  "mcp_disabled_tools", "mcp_tool_call_limits", // 0053 (MO)
  "scim_token", "scim_user", "scim_group", "scim_team_member", "scim_event", // 0054 (SM)
  "security_event", // 0055 (AU)
] as const;

describe("Join-P6 prep: Phase 6's tables (CZ, MO, SM, AU)", () => {
  it("every one exists, wl_portal holds nothing on any of them (nor on a column), and its SELECT fails 42501", async () => {
    const found = (await relations()).filter((r) => r.schema === "public" && (PHASE6 as readonly string[]).includes(r.name)).map((r) => r.name);
    expect(found.sort()).toEqual([...PHASE6].sort());
    for (const t of PHASE6) {
      const r = await adminSql()`
        SELECT p.priv FROM unnest(${[...PRIVS]}::text[]) AS p(priv)
        WHERE has_table_privilege('wl_portal', ${t}::regclass, p.priv)
           OR (p.priv IN ('SELECT','INSERT','UPDATE','REFERENCES') AND has_any_column_privilege('wl_portal', ${t}::regclass, p.priv))`;
      expect([t, r.map((x) => x.priv)]).toEqual([t, []]);
      for (const s of [{}, { account: w.a.id, workspace: w.seed.workspaceId }])
        expect([t, await sqlState(asPortal(s, (x) => x.unsafe(`SELECT 1 FROM public.${t} LIMIT 1`)))]).toEqual([t, "42501"]);
    }
  });

  it("wl_app reads and writes each one (SELECT, INSERT, UPDATE, DELETE) and owns none; nothing more", async () => {
    for (const t of PHASE6) {
      const r = await adminSql()`
        SELECT p.priv, has_table_privilege('wl_app', ${t}::regclass, p.priv) AS has FROM unnest(${[...PRIVS]}::text[]) AS p(priv)`;
      const held = r.filter((x) => x.has).map((x) => x.priv).sort();
      expect([t, held]).toEqual([t, ["DELETE", "INSERT", "SELECT", "UPDATE"]]);
      const owner = await adminSql()`SELECT pg_get_userbyid(relowner) AS o FROM pg_class WHERE oid = ${t}::regclass`;
      expect([t, owner[0]!.o]).toEqual([t, "wl_owner"]);
    }
  });
});

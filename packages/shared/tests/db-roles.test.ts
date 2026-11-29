import { describe, expect, it } from "vitest";
import {
  FORBIDDEN_ROLES,
  grantStatements,
  quoteIdent,
  roleOptions,
  roleStatements,
} from "../src/db/roles.mjs";

/**
 * The SQL `roles.mjs` sends, without a database. The real effect of each statement is
 * `db-roles.int.test.ts`; this pins what is sent, and what is refused before anything is.
 */
const base = { product: "pampas", connectionLimit: 20 };

describe("roleOptions", () => {
  it("derives the role, the password variable and Cape's lock key from the product id", () => {
    const o = roleOptions(base);
    expect(o.role).toBe("pampas_app");
    expect(o.passwordName).toBe("PAMPAS_DB_APP_PASSWORD");
    expect(o.lock).toBe("pampas-runtime-role");
    expect(roleOptions({ product: "cape" }).lock).toBe("cape-runtime-role");
    expect(o.temporary).toBe(false);
  });

  it("refuses a name that could smuggle SQL or take a predefined role", () => {
    expect(() => roleOptions({ product: "x; DROP DATABASE y" })).toThrow(/product id refused/);
    expect(() => roleOptions({ product: "Pampas" })).toThrow(/product id refused/);
    expect(() => roleOptions({ ...base, role: 'a"b' })).toThrow(/role name refused/);
    expect(() => roleOptions({ ...base, role: "pg_monitor" })).toThrow(/role name refused/);
    expect(() => roleOptions({ ...base, role: "pg_anything" })).toThrow(/role name refused/);
  });

  it("refuses a revoke naming an odd table or privilege, and an empty pattern", () => {
    expect(() => roleOptions({ ...base, revokes: [{ tables: ["a;b"], privileges: ["DELETE"] }] })).toThrow(/table/);
    expect(() => roleOptions({ ...base, revokes: [{ tables: [], privileges: ["DELETE"] }] })).toThrow(/table/);
    expect(() => roleOptions({ ...base, revokes: [{ tables: ["t"], privileges: ["ALL"] }] })).toThrow(/privilege/);
    expect(() => roleOptions({ ...base, truncateLike: "" })).toThrow(/truncateLike/);
  });
});

describe("roleStatements (the cluster half)", () => {
  it("creates a login that is no superuser and may create neither databases nor roles, with a connection limit", () => {
    const [stmt, ...rest] = roleStatements(roleOptions(base), { exists: false, memberOf: [] });
    expect(stmt).toBe(
      'CREATE ROLE "pampas_app" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT 20',
    );
    expect(rest).toEqual([]);
  });

  it("alters an existing role back to the same attributes, and never carries the password", () => {
    const stmts = roleStatements(roleOptions(base), { exists: true, memberOf: [] });
    expect(stmts[0]).toMatch(/^ALTER ROLE "pampas_app" LOGIN NOSUPERUSER /);
    expect(stmts.join("\n")).not.toMatch(/PASSWORD/);
  });

  it("refuses an unlimited or missing connection limit", () => {
    for (const connectionLimit of [undefined, -1, 0, 1.5, 100000]) {
      expect(() => roleStatements(roleOptions({ ...base, connectionLimit }), { exists: false, memberOf: [] }))
        .toThrow(/connectionLimit/);
    }
  });

  it("takes back every monitoring or bulk-data role it finds, and leaves other memberships alone", () => {
    const stmts = roleStatements(roleOptions(base), { exists: true, memberOf: ["pg_monitor", "pg_read_all_data", "other"] });
    expect(stmts.slice(1)).toEqual(['REVOKE "pg_monitor" FROM "pampas_app"', 'REVOKE "pg_read_all_data" FROM "pampas_app"']);
    expect(FORBIDDEN_ROLES).toEqual(["pg_monitor", "pg_read_all_stats", "pg_read_all_data", "pg_write_all_data", "pg_signal_backend"]);
  });
});

describe("grantStatements (the database half)", () => {
  const state = { database: "pampas", existingTables: [], truncateTables: [] };

  it("closes the database to PUBLIC and opens it to the role only", () => {
    const stmts = grantStatements(roleOptions(base), state);
    expect(stmts.slice(0, 3)).toEqual([
      'REVOKE CONNECT, TEMPORARY ON DATABASE "pampas" FROM PUBLIC',
      'GRANT CONNECT ON DATABASE "pampas" TO "pampas_app"',
      'REVOKE TEMPORARY ON DATABASE "pampas" FROM "pampas_app"',
    ]);
    expect(stmts).toContain("REVOKE ALL ON SCHEMA public FROM PUBLIC");
    expect(stmts).toContain('GRANT USAGE ON SCHEMA public TO "pampas_app"');
    expect(stmts).toContain('REVOKE CREATE ON SCHEMA public FROM "pampas_app"');
  });

  it("grants rows, sequences and functions, never TRUNCATE, TRIGGER or REFERENCES, and the same by default", () => {
    const stmts = grantStatements(roleOptions(base), state).join("\n");
    expect(stmts).toContain('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM "pampas_app"');
    expect(stmts).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "pampas_app"');
    expect(stmts).toContain('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "pampas_app"');
    expect(stmts).toContain('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO "pampas_app"');
    expect(stmts).toContain('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "pampas_app"');
    expect(stmts).toContain('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO "pampas_app"');
    expect(stmts).toContain('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO "pampas_app"');
    expect(stmts).not.toMatch(/GRANT[^\n]*(TRUNCATE|TRIGGER|REFERENCES)/);
    expect(stmts).not.toMatch(/pg_monitor|pg_read_all|pg_write_all|pg_signal_backend/);
  });

  it("grants TEMPORARY only when asked", () => {
    expect(grantStatements(roleOptions({ ...base, temporary: true }), state))
      .toContain('GRANT TEMPORARY ON DATABASE "pampas" TO "pampas_app"');
  });

  it("revokes after the blanket grant, only on the tables that exist, and grants TRUNCATE on the pattern's tables", () => {
    const o = roleOptions({
      ...base,
      revokes: [
        { tables: ["call_events", "access_log"], privileges: ["UPDATE", "DELETE"] },
        { tables: ["not_yet"], privileges: ["DELETE"] },
      ],
      truncateLike: "report\\_%",
    });
    const stmts = grantStatements(o, { database: "pampas", existingTables: ["call_events", "access_log"], truncateTables: ["report_days"] });
    const blanket = stmts.indexOf('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "pampas_app"');
    const revoke = stmts.indexOf('REVOKE UPDATE, DELETE ON public."call_events", public."access_log" FROM "pampas_app"');
    expect(revoke).toBeGreaterThan(blanket);
    expect(stmts.join("\n")).not.toContain("not_yet");
    expect(stmts.at(-1)).toBe('GRANT TRUNCATE ON public."report_days" TO "pampas_app"');
  });

  it("quotes a database name it did not choose", () => {
    expect(grantStatements(roleOptions(base), { ...state, database: 'odd"name' })[0])
      .toBe('REVOKE CONNECT, TEMPORARY ON DATABASE "odd""name" FROM PUBLIC');
    expect(() => quoteIdent("")).toThrow();
  });
});

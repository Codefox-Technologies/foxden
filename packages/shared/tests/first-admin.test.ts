import { describe, expect, it, vi } from "vitest";
import { FIRST_ADMIN_LOCK_KEY, insertFirstAdmin, setupTokenMissing, setupTokenOk } from "../src/auth/first-admin.ts";

/**
 * What this prevents: **two concurrent first boots each creating an
 * administrator.** The `WHERE NOT EXISTS` guard alone does not, because two
 * overlapping statements can both snapshot an empty table before either
 * commits. The transaction-scoped advisory lock is what serializes them, and
 * it has to be taken BEFORE the guarded insert — a lock taken after it is
 * decoration.
 */

const users = { toString: () => '"users"' };

function fakeDb(rows: unknown[]) {
  const statements: string[] = [];
  const params: unknown[][] = [];
  const tx = {
    execute: (query: unknown) => {
      const q = query as { queryChunks?: unknown[] };
      // Drizzle's sql`` object: stringify its chunks rather than compile it.
      statements.push(JSON.stringify(q.queryChunks ?? q));
      params.push([]);
      return Promise.resolve(statements.length === 1 ? [] : rows);
    },
  };
  return {
    statements,
    db: { transaction: <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx) },
  };
}

const row = { id: "usr_1", email: "a@b.co", name: "A", passwordHash: "h" };

describe("insertFirstAdmin", () => {
  it("takes the advisory lock before the guarded insert", async () => {
    const { db, statements } = fakeDb([{ id: "usr_1" }]);
    await insertFirstAdmin(db, users, row);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain("pg_advisory_xact_lock");
    expect(statements[0]).toContain(String(FIRST_ADMIN_LOCK_KEY));
    // The insert is second, and it still carries its own guard: the lock
    // serializes contenders, the guard is what the loser then loses on.
    expect(statements[1]).toContain("insert into");
    expect(statements[1]).toContain("where not exists");
  });

  it("resolves undefined when the guard matched nothing — the loser of the race", async () => {
    const { db } = fakeDb([]);
    await expect(insertFirstAdmin(db, users, row)).resolves.toBeUndefined();
    // The caller turns this into "registration is closed"; it must never be
    // mistaken for a created user.
  });

  it("runs entirely inside one transaction", async () => {
    const inside = vi.fn();
    const db = {
      transaction: async <T>(fn: (t: { execute: (q: unknown) => Promise<unknown> }) => Promise<T>) => {
        const out = await fn({ execute: async () => { inside(); return [{ id: "x" }]; } });
        return out;
      },
    };
    await insertFirstAdmin(db, users, row);
    // Both statements: an advisory *xact* lock released at the end of a
    // transaction the insert is not part of would guard nothing.
    expect(inside).toHaveBeenCalledTimes(2);
  });
});

describe("setupTokenOk / setupTokenMissing", () => {
  it("an unconfigured production box opens first boot to nobody (whoever posts first must not become admin)", () => {
    expect(setupTokenOk(undefined, undefined, "production")).toBe(false);
    expect(setupTokenOk("anything", undefined, "production")).toBe(false);
    expect(setupTokenMissing(undefined, "production")).toBe(true);
  });
  it("a dev box with no token opens it", () => {
    expect(setupTokenOk(undefined, undefined, "development")).toBe(true);
    expect(setupTokenMissing(undefined, "development")).toBe(false);
  });
  it("a configured token opens it only for the same string, never a prefix, extension, empty or non-string", () => {
    const want = "tok_0123456789abcdef";
    expect(setupTokenOk(want, want, "production")).toBe(true);
    expect(setupTokenOk(`${want}x`, want, "production")).toBe(false);
    expect(setupTokenOk(want.slice(0, 5), want, "production")).toBe(false);
    expect(setupTokenOk("", want, "production")).toBe(false);
    expect(setupTokenOk(["array"], want, "production")).toBe(false);
    expect(setupTokenMissing(want, "production")).toBe(false);
  });
});

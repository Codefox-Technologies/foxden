import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createApiKeyStore, type ApiKeysTable } from "../src/keys/api-keys.ts";

/**
 * The store names columns by the product's own property names, so a fake table
 * that maps each name to itself lets the condition builders be plain row
 * predicates — what the store passes to `.where()` is then exactly what the
 * fake applies, and the filtering under test is the store's own.
 */
type Pred = (row: Record<string, unknown>) => boolean;
vi.mock("drizzle-orm", () => ({
  eq: (col: string, value: unknown): Pred => (row) => row[col] === value,
  isNull: (col: string): Pred => (row) => row[col] == null,
  and:
    (...parts: Array<Pred | undefined>): Pred =>
    (row) =>
      parts.every((p) => (p ? p(row) : true)),
  desc: (col: string) => col,
}));

/**
 * The store's own tests: everything that does not need Postgres. Each product's
 * integration suite still exercises the SQL against a real database.
 *
 * Two of these name an attack (AGENTS.md rule 4): a revoked key must not
 * authenticate, and the plaintext must not be recoverable from what is stored.
 */

interface Row {
  id: string;
  label: string;
  digestSha256: string;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
}

/** A stand-in for drizzle's builders over one in-memory array of rows. */
function fakeDb(rows: Array<Record<string, unknown>> = []) {
  let match: ((row: Record<string, unknown>) => boolean) | null = null;
  const where = (p: unknown) => p as (row: Record<string, unknown>) => boolean;

  const db = {
    select: (fields?: Record<string, unknown>) => {
      const chain: Record<string, unknown> = {};
      let filter: ((row: Record<string, unknown>) => boolean) | undefined;
      chain.from = () => chain;
      chain.where = (p: unknown) => {
        filter = p ? where(p) : undefined;
        return chain;
      };
      chain.orderBy = () => chain;
      chain.limit = () => chain;
      chain.then = (ok: (v: unknown) => unknown, err?: (e: unknown) => unknown) => {
        const found = rows.filter((r) => (filter ? filter(r) : true));
        const projected = fields
          ? found.map((r) => Object.fromEntries(Object.keys(fields).map((k) => [k, r[k]])))
          : found;
        return Promise.resolve(projected).then(ok, err);
      };
      return chain;
    },
    insert: () => ({
      values: (v: Record<string, unknown>) => {
        rows.push({ lastUsedAt: null, revokedAt: null, expiresAt: null, ...v });
        return Promise.resolve();
      },
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        const done = (touched: Array<Record<string, unknown>>) => {
          for (const r of touched) Object.assign(r, values);
          return touched;
        };
        const chain: Record<string, unknown> = {};
        chain.where = (p: unknown) => {
          match = where(p);
          return chain;
        };
        chain.returning = () => Promise.resolve(done(rows.filter((r) => (match ? match(r) : true))));
        chain.then = (ok: (v: unknown) => unknown) =>
          Promise.resolve(done(rows.filter((r) => (match ? match(r) : true)))).then(ok);
        return chain;
      },
    }),
  };
  return { db, rows };
}

const table = {
  table: { id: "id", digestSha256: "digestSha256", lastUsedAt: "lastUsedAt", revokedAt: "revokedAt", createdAt: "createdAt" },
  digest: "digestSha256",
  expiresAt: "expiresAt",
} as unknown as ApiKeysTable & { table: { $inferSelect: Row } };

/** A real one-way digest, so "the plaintext is not in the row" means something. */
const sha256Hex = (token: string) => createHash("sha256").update(token).digest("hex");

function store(rows: Array<Record<string, unknown>> = []) {
  const { db, rows: stored } = fakeDb(rows);
  let n = 0;
  let secret = 0;
  return {
    stored,
    /** The one stored row, named so a strict index is not a `?` at every use. */
    row: (i = 0) => {
      const found = stored[i];
      if (!found) throw new Error(`no stored row at ${i}`);
      return found;
    },
    db,
    keys: createApiKeyStore({
      table,
      newId: () => `key_${++n}`,
      mintPrefix: "csk_",
      newSecret: () => `secret${++secret}`.padEnd(32, "0"),
      digest: sha256Hex,
    }),
  };
}

describe("createApiKeyStore", () => {
  it("mints a prefixed key, returns the plaintext once, and stores only its digest", async () => {
    const { keys, row, db } = store();
    const minted = await keys.mint(db, { label: "ci" });

    expect(minted.key.startsWith("csk_")).toBe(true);
    expect(minted.prefix).toBe(minted.key.slice(0, 12));
    // The attack this names: reading the table back must not yield the key.
    // Nothing in the row equals, or contains, the plaintext.
    expect(Object.values(row())).not.toContain(minted.key);
    expect(JSON.stringify(row())).not.toContain(minted.key);
    expect(row().digestSha256).toBe(sha256Hex(minted.key));
  });

  it("authenticates a live key and bumps lastUsedAt", async () => {
    const { keys, row, db } = store();
    const minted = await keys.mint(db, { label: "ci" });
    expect(row().lastUsedAt).toBeNull();

    const result = await keys.authenticate(db, minted.key);
    if (!result.ok) throw new Error(`expected acceptance, got ${result.reason}`);
    expect(result.row.id).toBe(minted.id);
    expect(result.row.lastUsedAt).toBeInstanceOf(Date);
    expect(row().lastUsedAt).toBeInstanceOf(Date);
  });

  it("refuses a revoked key, and does not touch lastUsedAt for it", async () => {
    // The attack: a key that has been taken away must stop opening the door on
    // the very next request, and must not read as recently used afterwards.
    const { keys, row, db } = store();
    const minted = await keys.mint(db, { label: "stolen laptop" });
    expect(await keys.revoke(db, minted.id)).toBe(true);

    const result = await keys.authenticate(db, minted.key);
    expect(result).toEqual({ ok: false, reason: "revoked" });
    expect(row().revokedAt).toBeInstanceOf(Date);
    expect(row().lastUsedAt).toBeNull();
  });

  it("revokes idempotently, keeping the first revoke's instant", async () => {
    const { keys, row, db } = store();
    const minted = await keys.mint(db, { label: "ci" });
    await keys.revoke(db, minted.id);
    const first = row().revokedAt;

    expect(await keys.revoke(db, minted.id)).toBe(false);
    expect(row().revokedAt).toBe(first);
  });

  it("refuses a plaintext of the wrong shape without a lookup, and an unknown digest", async () => {
    const { keys, db } = store();
    expect(await keys.authenticate(db, "pfk_somebody-elses-key")).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(await keys.authenticate(db, "csk_never-minted")).toEqual({ ok: false, reason: "unknown" });
  });

  it("refuses an expired key where the table has an expiry column", async () => {
    const { keys, row, db } = store();
    const minted = await keys.mint(db, { label: "short-lived" });
    row().expiresAt = new Date(Date.now() - 1000);

    expect(await keys.authenticate(db, minted.key)).toEqual({ ok: false, reason: "expired" });
  });

  it("lists through a projection, so a listing cannot carry the digest", async () => {
    const { keys, db } = store();
    await keys.mint(db, { label: "one" });
    await keys.mint(db, { label: "two" });

    const listed = await keys.list<{ id: string; label: string }>(db, {
      columns: { id: "id", label: "label" },
    });
    expect(listed).toHaveLength(2);
    for (const row of listed) expect(row).not.toHaveProperty("digestSha256");
  });
});

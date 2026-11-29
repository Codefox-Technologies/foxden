import { eq, sql } from "drizzle-orm";
import { boolean, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { createInviteStore } from "../src/auth/invite-store.ts";
import { linkTokenDigest } from "../src/auth/link-token.ts";
import { createNotificationStore } from "../src/notifications/store.ts";

const notifications = pgTable("notifications", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  inInbox: boolean("in_inbox").notNull().default(true),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
const userInvites = pgTable("user_invites", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  tokenHash: text("token_hash").notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

const dialect = new PgDialect();
const render = (q: unknown) => dialect.sqlToQuery(q as never);

/** A drizzle-shaped builder that records the statement kind and the WHERE it was given, and answers `rows`. */
function fakeDb(rows: unknown[] = []) {
  const calls: Array<{ kind: string; where?: { sql: string; params: unknown[] }; set?: unknown; values?: unknown }> = [];
  const chain = (kind: string) => {
    const call: (typeof calls)[number] = { kind };
    calls.push(call);
    const self: Record<string, unknown> = {};
    for (const m of ["from", "orderBy", "limit", "returning"]) self[m] = () => self;
    self.where = (w: unknown) => ((call.where = render(w)), self);
    self.set = (v: unknown) => ((call.set = v), self);
    self.values = (v: unknown) => ((call.values = v), self);
    self.then = (resolve: (v: unknown) => unknown) => resolve(rows);
    return self;
  };
  return {
    calls,
    db: { select: () => chain("select"), insert: () => chain("insert"), update: () => chain("update"), delete: () => chain("delete") },
  };
}

describe("createNotificationStore", () => {
  const store = createNotificationStore({ table: notifications });

  it("an empty id list touches nothing", async () => {
    const f = fakeDb();
    expect(await store.markRead(f.db, "u1", [])).toBe(0);
    expect(await store.clear(f.db, "u1", [])).toBe(0);
    expect(f.calls).toEqual([]);
  });

  it("marking read is scoped to the person: another person's id in the list is not matched", async () => {
    const f = fakeDb([{ id: "n1" }]);
    expect(await store.markRead(f.db, "u1", ["n1", "n2"])).toBe(1);
    const { sql: text, params } = f.calls[0]!.where!;
    expect(text).toContain('"user_id" = $1');
    expect(text).toContain('"read_at" is null');
    expect(text).toContain('"id" in ($2, $3)');
    expect(params).toEqual(["u1", "n1", "n2"]);
  });

  it("the product's own condition rides along (an organisation, the inbox flag)", async () => {
    const f = fakeDb([]);
    await store.clear(f.db, "u1", undefined, { where: eq(notifications.inInbox, true) });
    expect(f.calls[0]!.where!.sql).toContain('"in_inbox" = $2');
    await store.unreadCount(f.db, "u1", { where: sql`1 = 1` });
    expect(f.calls[1]!.where!.sql).toContain("1 = 1");
  });

  it("lists newest first at millisecond precision, keyset after a cursor", async () => {
    const f = fakeDb([]);
    await store.list(f.db, "u1", { limit: 20, before: { createdAt: "2026-11-05T10:00:00.000Z", id: "n9" }, unreadOnly: true });
    const where = f.calls[0]!.where!;
    expect(where.sql).toContain("date_trunc('milliseconds'");
    expect(where.sql).toContain("<");
    expect(where.params).toContain("n9");
  });

  it("sweeps in batches until a short batch", async () => {
    let n = 0;
    const batches = [[{ id: "a" }, { id: "b" }], [{ id: "c" }]];
    const db = {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => batches[n++] ?? [] }) }) }),
      delete: () => ({ where: () => ({ returning: async () => [{ id: "x" }] }) }),
    };
    expect(await store.sweep(db, { olderThan: new Date(), batch: 2 })).toBe(2);
  });
});

describe("createInviteStore", () => {
  const NOW = new Date("2026-11-05T10:00:00Z");
  const store = createInviteStore({ table: userInvites, now: () => NOW });

  it("stores only the digest of the token, with the expiry the product asked for", async () => {
    const f = fakeDb();
    const issued = await store.issue(f.db, { ttlMs: 7 * 86_400_000, values: { id: "inv_1", email: "a@b.co" } });
    const row = f.calls[0]!.values as Record<string, unknown>;
    expect(row.tokenHash).toBe(linkTokenDigest(issued.token));
    expect(row.tokenHash).not.toBe(issued.token);
    expect(row.expiresAt).toEqual(new Date(NOW.getTime() + 7 * 86_400_000));
    expect(issued.expiresAt).toEqual(row.expiresAt);
    expect(row).toMatchObject({ id: "inv_1", email: "a@b.co" });
  });

  it("keeps a product's own token format and digest (Fennec's purpose-keyed one)", async () => {
    const own = createInviteStore({ table: userInvites, digest: (t) => `hmac:${t}`, newToken: () => "fixed", now: () => NOW });
    const f = fakeDb();
    const { token } = await own.issue(f.db, { ttlMs: 1000, values: {} });
    expect(token).toBe("fixed");
    expect((f.calls[0]!.values as Record<string, unknown>).tokenHash).toBe("hmac:fixed");
  });

  it("claims only a live row: unused, unrevoked, strictly before expiry, in one UPDATE", async () => {
    const f = fakeDb([{ id: "inv_1" }]);
    expect(await store.claim(f.db, eq(userInvites.id, "inv_1"))).toEqual([{ id: "inv_1" }]);
    const c = f.calls[0]!;
    expect(c.kind).toBe("update");
    expect(c.where!.sql).toContain('"used_at" is null');
    expect(c.where!.sql).toContain('"revoked_at" is null');
    expect(c.where!.sql).toContain('"expires_at" >');
    expect(c.where!.params).toContain(NOW.toISOString());
  });

  it("looks a token up by its digest, never the token", async () => {
    const f = fakeDb([]);
    expect(await store.findLive(f.db, "tok")).toBeNull();
    expect(f.calls[0]!.where!.params).toContain(linkTokenDigest("tok"));
    expect(f.calls[0]!.where!.params).not.toContain("tok");
  });

  it("a table with no revoked_at column cannot revoke, and its liveness ignores it", async () => {
    const noRevoke = createInviteStore({ table: userInvites, revokedAt: null });
    await expect(noRevoke.revoke(fakeDb().db, sql`1 = 1`)).rejects.toThrow(/no revoked_at/);
    const f = fakeDb([]);
    await noRevoke.claim(f.db, sql`1 = 1`);
    expect(f.calls[0]!.where!.sql).not.toContain("revoked_at");
  });
});

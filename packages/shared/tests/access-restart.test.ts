import { expect, it, vi } from "vitest";
import { rememberedFold, type AccessFoldClient } from "../src/contracts/access-fold.ts";
import { createAccessRuntime } from "../src/contracts/feed-runtime.ts";
import { encodeRevocationCursor, type AccessChangeEntry } from "../src/contracts/revocations.ts";

/**
 * The attack: a person Admin removed keeps an open session, and the product restarts while Admin is not answering.
 * Each `product()` is a fresh process over the same database row.
 */

const AT = "2026-12-01T09:00:00.000Z";
const granted = (seq: number, user: string, expiresAt: string | null = null): AccessChangeEntry =>
  ({ kind: "granted", id: `g${seq}`, cursor: encodeRevocationCursor(seq), orgId: "org_1", app: "corsac", identityId: `idn_${user}`, externalUserId: user, role: "member", grantedAt: AT, expiresAt });
const revoked = (seq: number, user: string): AccessChangeEntry =>
  ({ kind: "revoked", id: `r${seq}`, cursor: encodeRevocationCursor(seq), orgId: "org_1", app: "corsac", identityId: `idn_${user}`, externalUserId: user, reason: "grant_revoked", revokedAt: AT });

/** The `access_fold` table, as far as the two statements go. */
function database(): AccessFoldClient & { writes: number } {
  const rows = new Map<string, { cursor: string; entries: string }>();
  return {
    writes: 0,
    async unsafe(query, params = []) {
      const [origin, cursor, entries] = params as [string, string, string];
      if (query.startsWith("SELECT")) return rows.has(origin) ? [rows.get(origin)!] : [];
      this.writes++;
      rows.set(origin, { cursor, entries });
      return [];
    },
  };
}

function product(db: AccessFoldClient, admin: { entries: AccessChangeEntry[] | null }, clock = { ms: Date.parse(AT) + 1000 }) {
  return createAccessRuntime({
    app: "corsac",
    config: () => ({ origin: "https://admin.test", secret: "s".repeat(32) }),
    mode: () => "enforce",
    memory: rememberedFold(() => db),
    now: () => clock.ms,
    logger: { info: vi.fn(), warn: vi.fn() },
    fetchImpl: (async (input: RequestInfo | URL) => {
      if (!admin.entries) throw new Error("connect ECONNREFUSED");
      const { searchParams } = new URL(String(input));
      const since = searchParams.get("since") ?? "";
      const entries = admin.entries.filter((e) => e.cursor > since).slice(0, Number(searchParams.get("limit") ?? 500));
      return Response.json({ entries, nextCursor: entries.at(-1)?.cursor ?? since, servedAt: AT });
    }) as typeof fetch,
  });
}

it("a removed person stays out when the product restarts and Admin is not answering", async () => {
  const db = database();
  await product(db, { entries: [granted(1, "ann"), granted(2, "bob"), revoked(3, "bob"), granted(4, "cy", "2026-12-01T09:00:00.500Z")] }).decideAccess("ann");

  const restarted = product(db, { entries: null });
  expect(await restarted.decideAccess("bob")).toMatchObject({ allow: false, reason: "grant_revoked" });
  expect(await restarted.decideAccess("cy")).toMatchObject({ allow: false, reason: "grant_expired" });
  expect(await restarted.decideAccess("ann")).toMatchObject({ allow: true });
  // Nobody is shut out by a fold that is older than their access.
  expect(await restarted.decideAccess("dee")).toMatchObject({ allow: true, reason: "no_fact_yet" });
});

it("Admin's first answer replaces what was remembered, even from an Admin restored to before it", async () => {
  const db = database();
  await product(db, { entries: [granted(1, "bob"), revoked(5, "bob")] }).decideAccess("bob");

  const back = product(db, { entries: [granted(1, "bob")] });
  expect(await back.decideAccess("bob")).toMatchObject({ allow: true });
  expect(await product(db, { entries: null }).decideAccess("bob")).toMatchObject({ allow: true });
});

it("writes only what changed, and a database that fails leaves the decision as it was", async () => {
  const db = database();
  const clock = { ms: Date.parse(AT) + 1000 };
  const runtime = product(db, { entries: [granted(1, "ann")] }, clock);
  await runtime.decideAccess("ann");
  clock.ms += 120_000;
  await runtime.decideAccess("ann");
  expect(db.writes).toBe(1);

  const broken: AccessFoldClient = { unsafe: async () => Promise.reject(new Error('relation "access_fold" does not exist')) };
  expect(await product(broken, { entries: [granted(1, "bob"), revoked(2, "bob")] }).decideAccess("bob")).toMatchObject({ allow: false });
  expect(await product(broken, { entries: null }).decideAccess("bob")).toMatchObject({ allow: true, reason: "no_fact_yet" });
});

it("a history longer than one read refuses nobody it has not reached, and keeps out who it last knew was removed", async () => {
  const db = database();
  // One read takes 10,000 changes: everybody's last word is in the second.
  const history = [granted(1, "bob"), granted(2, "zed"), ...Array.from({ length: 10_100 }, (_, i) => granted(i + 3, `x${i}`)), revoked(10_200, "bob"), granted(10_201, "ann")];
  await product(db, { entries: [granted(1, "bob"), revoked(10_200, "bob"), granted(10_201, "ann")] }).decideAccess("ann");

  const restarted = product(db, { entries: history });
  const [ann, bob] = await Promise.all([restarted.decideAccess("ann"), restarted.decideAccess("bob")]);
  expect(ann).toMatchObject({ allow: true, reason: "no_fact_yet" });
  expect(bob).toMatchObject({ allow: false, reason: "grant_revoked" });

  // The next request reads on at once, whatever the clock says; then the history itself decides.
  expect(await restarted.decideAccess("ann")).toMatchObject({ allow: true, reason: null });
  expect(await restarted.decideAccess("bob")).toMatchObject({ allow: false, reason: "grant_revoked" });
  expect(await restarted.decideAccess("nobody")).toMatchObject({ allow: false, reason: "no_grant" });
});

import { expect, it, vi } from "vitest";
import { foldPeopleFromAdmin, roleFromGrant, type FoldMember, type PeopleFoldPort } from "../src/access/people-master.ts";
import { rememberedFold, type AccessFoldClient } from "../src/contracts/access-fold.ts";
import { createAccessRuntime } from "../src/contracts/feed-runtime.ts";
import { encodeRevocationCursor, type AccessChangeEntry } from "../src/contracts/revocations.ts";

/**
 * A mistake one way leaves a leaver's mailbox being read; the other way switches off a team because Admin was
 * down, empty or restored. Each `product()` is one process over one Admin.
 */

const AT = "2026-12-01T09:00:00.000Z";
const LATER = "2026-12-01T10:00:00.000Z";
const granted = (seq: number, user: string, role = "member", grantedAt = AT): AccessChangeEntry =>
  ({ kind: "granted", id: `g${seq}`, cursor: encodeRevocationCursor(seq), orgId: "org_1", app: "corsac", identityId: `idn_${user}`, externalUserId: user, role, grantedAt, expiresAt: null });
const revoked = (seq: number, user: string, reason: "identity_suspended" | "grant_revoked" | "app_disabled" = "identity_suspended"): AccessChangeEntry =>
  ({ kind: "revoked", id: `r${seq}`, cursor: encodeRevocationCursor(seq), orgId: "org_1", app: "corsac", identityId: `idn_${user}`, externalUserId: user, reason, revokedAt: AT });

function database(): AccessFoldClient {
  const rows = new Map<string, { cursor: string; entries: string }>();
  return {
    async unsafe(query, params = []) {
      const [origin, cursor, entries] = params as [string, string, string];
      if (query.startsWith("SELECT")) return rows.has(origin) ? [rows.get(origin)!] : [];
      rows.set(origin, { cursor, entries });
      return [];
    },
  };
}

/** `mark`: the feed position after which a removal switches somebody off. Absent is 0, a new install; null is an Admin that sends none. */
type Admin = { entries: AccessChangeEntry[] | null; mark?: number | null };

function runtime(admin: Admin, options: { mode?: "enforce" | "shadow"; db?: AccessFoldClient; pageLimit?: number } = {}) {
  return createAccessRuntime({
    app: "corsac",
    config: () => ({ origin: "https://admin.test", secret: "s".repeat(32) }),
    mode: () => options.mode ?? "enforce",
    ...(options.db ? { memory: rememberedFold(() => options.db!) } : {}),
    now: () => Date.parse(LATER),
    logger: { info: vi.fn(), warn: vi.fn() },
    fetchImpl: (async (input: RequestInfo | URL) => {
      if (!admin.entries) throw new Error("connect ECONNREFUSED");
      const { searchParams } = new URL(String(input));
      const since = searchParams.get("since") ?? "";
      const entries = admin.entries.filter((e) => e.cursor > since).slice(0, Number(searchParams.get("limit") ?? 500));
      const mark = admin.mark === null ? {} : { switchOffAfter: encodeRevocationCursor(admin.mark ?? 0) };
      return Response.json({ entries, nextCursor: entries.at(-1)?.cursor ?? since, servedAt: AT, ...mark });
    }) as typeof fetch,
  });
}

/** A product's people, and the port its fold lends, with the last-admin rule every product keeps. */
function product(admin: Admin, people: Record<string, { role: "admin" | "member"; off?: Date; kind?: string }>, options: Parameters<typeof runtime>[1] = {}) {
  class LastAdmin extends Error {}
  const feed = runtime(admin, options);
  const port: PeopleFoldPort<FoldMember, { role: "admin" | "member" }> = {
    listMembers: async () => Object.entries(people).map(([id, p]) => ({ id, role: p.role, kind: p.kind ?? "person", disabledAt: p.off ?? null })),
    liveGrants: () => feed.liveGrants(),
    removals: () => feed.removals(),
    mapGrant: roleFromGrant,
    applyRole: async (id, to) => void (people[id]!.role = to.role),
    reactivate: async (id) => void delete people[id]!.off,
    deactivate: async (id) => {
      const others = Object.entries(people).filter(([other, p]) => other !== id && p.role === "admin" && !p.off);
      if (people[id]!.role === "admin" && others.length === 0) throw new LastAdmin("the last person who can manage this product");
      people[id]!.off = new Date(LATER);
    },
    isRefusal: (e) => e instanceof LastAdmin,
    logger: { warn: vi.fn() },
  };
  return { fold: () => foldPeopleFromAdmin(port), people, on: (id: string) => !people[id]!.off };
}

const team = () => ({ ann: { role: "admin" as const }, bob: { role: "member" as const }, cy: { role: "member" as const } });

it("a person suspended in Admin is switched off, and nobody else", async () => {
  const p = product({ entries: [granted(1, "ann", "admin"), granted(2, "bob"), revoked(3, "bob")] }, team());
  expect(await p.fold()).toMatchObject({ deactivated: 1, kept: [] });
  expect([p.on("ann"), p.on("bob"), p.on("cy")]).toEqual([true, false, true]);
  // A second pass finds nothing to do.
  expect(await p.fold()).toMatchObject({ deactivated: 0, reactivated: 0 });
});

it("somebody the feed does not name stays on: an empty feed, and an Admin restored to before they joined", async () => {
  const empty = product({ entries: [] }, team());
  expect(await empty.fold()).toMatchObject({ deactivated: 0 });
  const restored = product({ entries: [granted(1, "ann", "admin")] }, team());
  expect(await restored.fold()).toMatchObject({ deactivated: 0 });
  expect([empty.on("bob"), empty.on("cy"), restored.on("bob"), restored.on("cy")]).toEqual([true, true, true, true]);
});

it("a read that failed switches nobody off, whatever was read before or kept across a restart", async () => {
  const db = database();
  const admin: Admin = { entries: [granted(1, "ann", "admin"), granted(2, "bob")] };
  const p = product(admin, team(), { db });
  await p.fold();
  // Admin suspends Bob and then stops answering: this process never read it.
  admin.entries = null;
  expect(await p.fold()).toMatchObject({ deactivated: 0 });

  // A restart with the kept fold saying Bob was removed, and Admin still down: the door refuses him, the row stays.
  const kept = database();
  await runtime({ entries: [granted(2, "bob"), revoked(3, "bob")] }, { db: kept }).decideAccess("bob");
  const restarted = product({ entries: null }, team(), { db: kept });
  expect(await restarted.fold()).toMatchObject({ deactivated: 0 });
  expect(restarted.on("bob")).toBe(true);
});

it("shadow mode, and a reason that names no person, switch nobody off", async () => {
  const entries = [granted(1, "ann", "admin"), granted(2, "bob"), revoked(3, "bob")];
  const shadow = product({ entries }, team(), { mode: "shadow" });
  expect(await shadow.fold()).toMatchObject({ deactivated: 0 });
  const company = product({ entries: [granted(1, "ann", "admin"), granted(2, "bob"), revoked(3, "bob", "app_disabled"), revoked(4, "ann", "app_disabled")] }, team());
  expect(await company.fold()).toMatchObject({ deactivated: 0 });
  expect([shadow.on("bob"), company.on("bob"), company.on("ann")]).toEqual([true, true, true]);
});

it("access given back after the removal brings the person back, and a level change removes nobody", async () => {
  const admin: Admin = { entries: [granted(1, "ann", "admin"), granted(2, "bob"), revoked(3, "bob")] };
  const p = product(admin, team());
  await p.fold();
  expect(p.on("bob")).toBe(false);
  admin.entries = [...admin.entries!, granted(4, "bob", "admin", "2026-12-01T11:00:00.000Z")];
  expect(await p.fold()).toMatchObject({ reactivated: 1, deactivated: 0 });
  expect(p.on("bob")).toBe(true);
  expect(p.people.bob!.role).toBe("admin");

  // Member to manager is a removal and a grant in the feed: the last word is the grant.
  const changed = product({ entries: [granted(1, "cy"), revoked(2, "cy", "grant_revoked"), granted(3, "cy", "admin")] }, team());
  expect(await changed.fold()).toMatchObject({ deactivated: 0 });
  expect(changed.on("cy")).toBe(true);
});

it("the last person who can manage is kept on and named, and goes once Admin has named another", async () => {
  const admin: Admin = { entries: [granted(1, "ann", "admin"), granted(2, "bob"), revoked(3, "ann")] };
  const p = product(admin, team());
  expect(await p.fold()).toMatchObject({ deactivated: 0, kept: ["ann"] });
  expect(p.on("ann")).toBe(true);
  // Bob is made a manager in Admin: he is one here before Ann is switched off, in the same pass.
  admin.entries = [...admin.entries!, revoked(4, "bob", "grant_revoked"), granted(5, "bob", "admin")];
  expect(await p.fold()).toMatchObject({ changed: 1, deactivated: 1, kept: [] });
  expect([p.on("ann"), p.on("bob")]).toEqual([false, true]);
});

it("an agent is never switched off by the fold, and a product that lends no deactivation is left alone", async () => {
  const p = product({ entries: [granted(1, "ann", "admin"), granted(2, "bot"), revoked(3, "bot")] }, { ann: { role: "admin" }, bot: { role: "member", kind: "agent" } });
  expect(await p.fold()).toMatchObject({ deactivated: 0 });
  expect(p.on("bot")).toBe(true);
});

it("somebody suspended before products switched people off stays as they are until an Owner says so in Admin", async () => {
  // Bob was suspended long ago (3); the mark is where the feed stood when Admin learned to switch people off.
  const admin: Admin = { entries: [granted(1, "ann", "admin"), granted(2, "bob"), revoked(3, "bob"), granted(4, "cy")], mark: 4 };
  const p = product(admin, team());
  expect(await p.fold()).toMatchObject({ deactivated: 0 });
  expect(p.on("bob")).toBe(true);
  // The Owner confirms in Admin, which writes the removal again; and Cy is suspended today.
  admin.entries!.push(revoked(5, "bob"), revoked(6, "cy"));
  expect(await p.fold()).toMatchObject({ deactivated: 2 });
  expect([p.on("ann"), p.on("bob"), p.on("cy")]).toEqual([true, false, false]);
});

it("an Admin that sends no mark, an older build or one restored, switches nobody off", async () => {
  const p = product({ entries: [granted(1, "ann", "admin"), granted(2, "bob"), revoked(3, "bob")], mark: null }, team());
  expect(await p.fold()).toMatchObject({ deactivated: 0 });
  expect(p.on("bob")).toBe(true);
});

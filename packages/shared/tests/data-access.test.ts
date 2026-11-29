import { describe, expect, it } from "vitest";
import {
  AgentAdminError,
  canChangeRole,
  changeRoleLocked,
  LastAdminError,
  MembershipError,
  type Member,
  type Role,
} from "../src/access/membership.ts";
import { isLinkLive, issueLinkToken, LINK_TTL_MS, linkTokenDigest, linkTtlDays, linkTtlHours } from "../src/auth/link-token.ts";
import { createPgClient, lazyPgClient } from "../src/db/client.ts";
import { clampLimit } from "../src/list/params.ts";
import { tablesToTruncate, truncateAll, type TruncateSql } from "../src/testing/truncate.ts";

const admin: Member = { id: "u_admin", email: "a@x.com", role: "admin", status: "active" };
const person: Member = { id: "u_person", email: "p@x.com", role: "member", status: "active" };
const agent: Member = { id: "u_agent", email: "bot@agents.x.com", role: "member", status: "active", kind: "agent" };

describe("an agent is never an admin", () => {
  it("refuses the attack: an admin promoting the org's agent identity to admin", () => {
    // Arctic let exactly this through on screen and over arctic_set_member_role:
    // the agent then reached every admin-only tool and counted as an admin.
    expect(canChangeRole([admin, agent], agent.id, "admin")).toEqual({ allowed: false, reason: "agent-admin" });
  });

  it("lets an agent that somehow holds admin be demoted, and does not count it as an admin", () => {
    const badAgent: Member = { ...agent, role: "admin" };
    expect(canChangeRole([admin, badAgent], badAgent.id, "member")).toEqual({ allowed: true });
    // The admin agent is not what keeps the last person admin from stepping down... it never could administer.
    expect(canChangeRole([admin, badAgent], admin.id, "member")).toEqual({ allowed: false, reason: "last-admin" });
  });

  it("a member with no kind is a person, as before", () => {
    expect(canChangeRole([admin, person], person.id, "admin")).toEqual({ allowed: true });
  });
});

function fakePort(members: Member[]) {
  const calls: string[] = [];
  return {
    calls,
    port: {
      lock: async () => void calls.push("lock"),
      members: async () => (calls.push("members"), members),
      write: async (target: Member, next: Role) => void calls.push(`write:${target.id}:${next}`),
    },
  };
}

describe("changeRoleLocked", () => {
  it("takes the lock before it reads, then writes", async () => {
    const { calls, port } = fakePort([admin, person]);
    const out = await changeRoleLocked(port, person.id, "admin");
    expect(out).toEqual({ changed: true, before: person });
    expect(calls).toEqual(["lock", "members", `write:${person.id}:admin`]);
  });

  it("refuses the last admin with the one LastAdminError, and writes nothing", async () => {
    const { calls, port } = fakePort([admin, person]);
    const err = await changeRoleLocked(port, admin.id, "member").catch((e) => e);
    expect(err).toBeInstanceOf(LastAdminError);
    expect(err).toBeInstanceOf(MembershipError);
    expect(err.reason).toBe("last-admin");
    expect(calls).not.toContain(`write:${admin.id}:member`);
  });

  it("refuses promoting an agent with AgentAdminError, and writes nothing", async () => {
    const { calls, port } = fakePort([admin, agent]);
    await expect(changeRoleLocked(port, agent.id, "admin")).rejects.toBeInstanceOf(AgentAdminError);
    expect(calls).toEqual(["lock", "members"]);
  });

  it("an unchanged role is no write and no audit", async () => {
    const { calls, port } = fakePort([admin, person]);
    expect(await changeRoleLocked(port, person.id, "member")).toEqual({ changed: false, target: person });
    expect(calls).toEqual(["lock", "members"]);
  });

  it("an unknown id is a not-found refusal", async () => {
    const { port } = fakePort([admin]);
    const err = await changeRoleLocked(port, "nobody", "admin").catch((e) => e);
    expect(err).toBeInstanceOf(MembershipError);
    expect(err.reason).toBe("not-found");
  });

  it("a product can keep its own words for the refusal", () => {
    expect(new LastAdminError("This is the only admin, promote someone else first").message).toBe(
      "This is the only admin, promote someone else first",
    );
  });
});

describe("hashed single-use links", () => {
  it("stores only the digest, and the digest is not the token", () => {
    const now = new Date("2026-11-04T10:00:00Z");
    const link = issueLinkToken(LINK_TTL_MS.corsacPasswordReset, now);
    expect(link.digest).toBe(linkTokenDigest(link.token));
    expect(link.digest).not.toContain(link.token);
    expect(link.expiresAt.toISOString()).toBe("2026-11-04T11:00:00.000Z");
  });

  it("records each product's lifetime exactly as shipped", () => {
    expect(linkTtlHours("corsacPasswordReset")).toBe(1);
    expect(linkTtlHours("arcticPasswordReset")).toBe(24);
    expect(linkTtlHours("libraryPasswordLink")).toBe(72);
    expect(linkTtlDays("corsacInvite")).toBe(7);
    expect(linkTtlDays("capeInvite")).toBe(7);
    expect(linkTtlDays("adminInvite")).toBe(7);
    expect(linkTtlDays("fennecPortalInvite")).toBe(7);
    expect(linkTtlDays("fennecInvite")).toBe(14);
    expect(linkTtlDays("arcticInvite")).toBe(14);
  });

  it("refuses a replayed, revoked or expired link", () => {
    const now = new Date("2026-11-04T10:00:00Z");
    const later = new Date("2026-11-04T11:00:00Z");
    expect(isLinkLive({ expiresAt: later }, now)).toBe(true);
    expect(isLinkLive({ expiresAt: later, usedAt: now }, now)).toBe(false);
    expect(isLinkLive({ expiresAt: later, revokedAt: now }, now)).toBe(false);
    expect(isLinkLive({ expiresAt: now }, now)).toBe(false); // the instant it expires
    expect(isLinkLive({ expiresAt: "not a date" }, now)).toBe(false);
    expect(isLinkLive(null, now)).toBe(false);
  });
});

describe("clampLimit / offsetPage", () => {
  const opts = { fallback: 20, max: 50 };
  it("defaults anything that is not a plain positive number", () => {
    for (const raw of [null, undefined, "", "abc", "20abc", "0", "-5", 0, -1, NaN, Infinity, {}]) {
      expect(clampLimit(raw, opts), String(raw)).toBe(20);
    }
  });
  it("truncates a fraction and caps", () => {
    expect(clampLimit("7", opts)).toBe(7);
    expect(clampLimit(" 7 ", opts)).toBe(7);
    expect(clampLimit(2.9, opts)).toBe(2);
    expect(clampLimit("500", opts)).toBe(50);
  });
});

describe("createPgClient", () => {
  it("opens one pool per name per process, and closeDb forgets it", async () => {
    let opened = 0;
    let ended = 0;
    const options = {
      name: "w16test",
      connect: () => (opened++, { end: async () => void ended++ }),
      wrap: (sql: { end(): Promise<void> }) => ({ sql }),
    };
    const a = createPgClient(options);
    const b = createPgClient(options);
    expect(opened).toBe(1);
    expect(b.sql).toBe(a.sql);
    expect(a.db.sql).toBe(a.sql);
    await a.closeDb();
    expect(ended).toBe(1);
    createPgClient(options);
    expect(opened).toBe(2);
    await createPgClient(options).closeDb();
  });

  it("lazily opens nothing until asked", async () => {
    let opened = 0;
    const lazy = lazyPgClient({ name: "w16lazy", connect: () => (opened++, { end: async () => {} }), wrap: (s) => s });
    expect(opened).toBe(0);
    expect(lazy.get()).toBe(lazy.get());
    expect(opened).toBe(1);
    await lazy.closeDb();
    lazy.get();
    expect(opened).toBe(2);
    await lazy.closeDb();
  });
});

describe("truncateAll", () => {
  function fakeSql(tables: string[]) {
    const statements: string[] = [];
    const tx: TruncateSql = {
      unsafe: async (q: string) => {
        statements.push(q);
        return q.startsWith("select tablename") ? tables.map((tablename) => ({ tablename })) : [];
      },
    };
    return { statements, root: { ...tx, begin: <T>(fn: (t: TruncateSql) => Promise<T>) => fn(tx) } };
  }

  it("empties every table but the kept ones, after `before`, in one statement", async () => {
    const { statements, root } = fakeSql(["schema_migrations", "users", "odd\"name"]);
    const emptied = await truncateAll(root, {
      keep: ["schema_migrations"],
      before: async (tx) => void (await tx.unsafe("select set_config('x', 'on', true)")),
    });
    expect(emptied).toEqual(["users", 'odd"name']);
    expect(statements[0]).toContain("set_config");
    expect(statements.at(-1)).toBe('TRUNCATE "public"."users", "public"."odd""name" RESTART IDENTITY CASCADE');
  });

  it("refuses the attack: an ambient DATABASE_URL naming a remote production host", async () => {
    const { statements, root } = fakeSql(["users"]);
    const remote = { ...root, options: { host: ["ep-example.us-east-1.aws.neon.tech"] } };
    await expect(truncateAll(remote)).rejects.toThrow(/refuses remote host/);
    expect(statements).toEqual([]);
    // Loopback and a Unix socket are local; CI's service container is allowed only when the caller says so.
    await truncateAll(Object.assign({}, root, { options: { host: ["127.0.0.1"] } }));
    await truncateAll(Object.assign({}, root, { options: { host: ["/var/run/postgresql"] } }));
    await truncateAll(remote, { allowRemote: true });
  });

  it("lists without truncating", async () => {
    const { statements, root } = fakeSql(["a", "b"]);
    expect(await tablesToTruncate(root, { keep: ["b"] })).toEqual(["a"]);
    expect(statements).toHaveLength(1);
  });
});

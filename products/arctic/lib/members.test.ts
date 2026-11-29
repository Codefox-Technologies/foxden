import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { AgentAdminError, LastAdminError } from "@codefox/shared/access";

vi.mock("server-only", () => ({}));

/**
 * Arctic's People domain, against a real Postgres database.
 *
 * The *rules* (last admin, no-op, not-found) are the shared package's and are
 * tested there. What is tested here is the half that only exists in this
 * product: that the persistence honours the verdict, that the guard re-reads
 * rather than trusting a caller's snapshot, and that an invitation is a
 * single-use fact about an address.
 */

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const previousAuthSecret = process.env.AUTH_SECRET;
process.env.AUTH_SECRET ??= "recall-members-test-secret";

const { applySchema } = await import("./db");
const {
  MembershipError,
  claimInviteForEmail,
  inviteMember,
  isDeactivated,
  listMembers,
  listPendingInvites,
  revokeInvite,
  setMemberActive,
  setMemberRole,
} = await import("./members");
const { getDb } = await import("./db");

await applySchema();

const ORG = "org_acme";
const OTHER_ORG = "org_other";

async function seed(): Promise<void> {
  const db = getDb()!;
  await db`delete from users`;
  await db`delete from user_invites`;
  await db`delete from organizations`;
  await db`insert into organizations (id, domain, name) values (${ORG}, 'acme.test', 'Acme')`;
  await db`insert into organizations (id, domain, name) values (${OTHER_ORG}, 'other.test', 'Other')`;
  await db`insert into users ${db([
    { id: "u_founder", email: "founder@acme.test", name: "Founder", org_id: ORG, role: "admin", created_at: "2026-01-01T00:00:00.000Z" },
    { id: "u_second", email: "second@acme.test", name: "Second", org_id: ORG, role: "admin", created_at: "2026-02-01T00:00:00.000Z" },
    { id: "u_member", email: "member@acme.test", name: "Member", org_id: ORG, role: "member", created_at: "2026-03-01T00:00:00.000Z" },
    { id: "u_outsider", email: "someone@other.test", name: "Outsider", org_id: OTHER_ORG, role: "admin", created_at: "2026-01-01T00:00:00.000Z" },
  ])}`;
}

beforeEach(seed);

afterAll(async () => {
  if (previousAuthSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previousAuthSecret;
  await testDb.drop();
});

describe("listMembers", () => {
  it("returns one org's people, oldest first, and nobody else's", async () => {
    const members = await listMembers(ORG);
    expect(members.map((m) => m.id)).toEqual(["u_founder", "u_second", "u_member"]);
    expect(members.every((m) => m.status === "active")).toBe(true);
  });

  it("reads any role that is not exactly admin as member", async () => {
    // The column is free text. An unrecognised value must land on the
    // LESS privileged reading, never the more privileged one.
    await getDb()!`update users set role = 'owner' where id = 'u_member'`;
    expect((await listMembers(ORG)).find((m) => m.id === "u_member")?.role).toBe("member");
  });
});

describe("setMemberRole", () => {
  it("promotes and demotes", async () => {
    expect((await setMemberRole(ORG, "u_member", "admin")).role).toBe("admin");
    expect((await setMemberRole(ORG, "u_member", "member")).role).toBe("member");
  });

  it("refuses to demote the last active manager", async () => {
    await setMemberRole(ORG, "u_second", "member");
    await expect(setMemberRole(ORG, "u_founder", "member")).rejects.toThrow(MembershipError);
    expect((await listMembers(ORG)).find((m) => m.id === "u_founder")?.role).toBe("admin");
  });

  it("does not count a deactivated admin toward the tally", async () => {
    // A switched-off admin administers nothing, so demoting the remaining one
    // must still be refused even though the row count says there are two.
    await setMemberActive(ORG, "u_second", false);
    await expect(setMemberRole(ORG, "u_founder", "member")).rejects.toThrow(MembershipError);
  });

  it("does not count an invited-but-never-joined admin either", async () => {
    // The invitation is a fact about an address, not a person who can sign in.
    await inviteMember({ orgId: ORG, email: "new@acme.test", role: "admin", invitedBy: "u_founder" });
    await setMemberRole(ORG, "u_second", "member");
    await expect(setMemberRole(ORG, "u_founder", "member")).rejects.toThrow(MembershipError);
  });

  it("treats an unchanged role as a no-op and writes nothing", async () => {
    const before = (await listMembers(ORG)).find((m) => m.id === "u_member");
    expect(await setMemberRole(ORG, "u_member", "member")).toEqual(before);
  });

  it("refuses to make an agent a manager, and writes nothing (the escalation a manager could otherwise reach)", async () => {
    await getDb()!`
      insert into users (id, email, name, org_id, role, kind, created_at)
      values ('u_agent', 'agent@acme.test', 'Agent', ${ORG}, 'member', 'agent', '2026-04-01T00:00:00.000Z')`;
    const refused = setMemberRole(ORG, "u_agent", "admin");
    await expect(refused).rejects.toThrow(AgentAdminError);
    await expect(refused).rejects.toMatchObject({ reason: "agent-admin" });
    const [row] = await getDb()!<{ role: string }[]>`select role from users where id = 'u_agent'`;
    expect(row!.role).toBe("member");
  });

  it("lets an agent left holding admin by older data be demoted, and does not count it as a manager", async () => {
    await getDb()!`
      insert into users (id, email, name, org_id, role, kind, created_at)
      values ('u_agent', 'agent@acme.test', 'Agent', ${ORG}, 'admin', 'agent', '2026-04-01T00:00:00.000Z')`;
    await setMemberRole(ORG, "u_second", "member");
    // The agent's admin row must not be what lets the last human admin step down.
    await expect(setMemberRole(ORG, "u_founder", "member")).rejects.toThrow(LastAdminError);
    expect((await setMemberRole(ORG, "u_agent", "member")).role).toBe("member");
  });

  it("refuses a user from another org rather than reaching across the tenant", async () => {
    await expect(setMemberRole(ORG, "u_outsider", "member")).rejects.toThrow(MembershipError);
    expect((await listMembers(OTHER_ORG)).find((m) => m.id === "u_outsider")?.role).toBe("admin");
  });
});

describe("setMemberActive", () => {
  it("switches an account off and back on", async () => {
    expect((await setMemberActive(ORG, "u_member", false)).status).toBe("deactivated");
    expect(await isDeactivated("u_member")).toBe(true);
    expect((await setMemberActive(ORG, "u_member", true)).status).toBe("active");
    expect(await isDeactivated("u_member")).toBe(false);
  });

  it("refuses to switch off the last active manager — the same hole as demotion", async () => {
    await setMemberRole(ORG, "u_second", "member");
    await expect(setMemberActive(ORG, "u_founder", false)).rejects.toThrow(MembershipError);
    expect(await isDeactivated("u_founder")).toBe(false);
  });

  it("keeps everything the person created", async () => {
    // Soft-disable is the only option offered, and this is why it has to be:
    // deleting the row would take the history naming them with it.
    await setMemberActive(ORG, "u_member", false);
    expect((await listMembers(ORG)).map((m) => m.id)).toContain("u_member");
  });

  it("reports an unknown id as deactivated=false, not as switched off", async () => {
    // An id that resolves to nobody is refused by the caller for a different
    // reason; answering "deactivated" would make that refusal say the wrong thing.
    expect(await isDeactivated("u_nobody")).toBe(false);
  });
});

describe("invitations", () => {
  it("stores only the token's digest", async () => {
    const { token } = await inviteMember({
      orgId: ORG,
      email: "New@Acme.test",
      role: "member",
      invitedBy: "u_founder",
    });
    const rows = await getDb()!<{ token_hash: string }[]>`select token_hash from user_invites`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).toBe(sha256Hex(token));
    expect(rows[0]!.token_hash).not.toBe(token);
  });

  it("normalises the address so a re-invite matches", async () => {
    await inviteMember({ orgId: ORG, email: "New@Acme.test", role: "member", invitedBy: "u_founder" });
    expect((await listPendingInvites(ORG)).map((i) => i.email)).toEqual(["new@acme.test"]);
  });

  it("replaces a live invitation instead of failing on the unique index", async () => {
    // Clicking invite twice means "send it again", not "error".
    await inviteMember({ orgId: ORG, email: "new@acme.test", role: "member", invitedBy: "u_founder" });
    const second = await inviteMember({
      orgId: ORG,
      email: "new@acme.test",
      role: "admin",
      invitedBy: "u_founder",
    });
    const pending = await listPendingInvites(ORG);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.id).toBe(second.invite.id);
    expect(pending[0]!.role).toBe("admin");
  });

  it("drops a revoked invitation off the pending list", async () => {
    const { invite } = await inviteMember({
      orgId: ORG,
      email: "new@acme.test",
      role: "member",
      invitedBy: "u_founder",
    });
    await revokeInvite(ORG, invite.id);
    expect(await listPendingInvites(ORG)).toEqual([]);
  });

  it("drops an expired invitation off the pending list without a sweep", async () => {
    await inviteMember({ orgId: ORG, email: "new@acme.test", role: "member", invitedBy: "u_founder" });
    await getDb()!`update user_invites set expires_at = '2020-01-01T00:00:00.000Z'`;
    expect(await listPendingInvites(ORG)).toEqual([]);
    expect(await claimInviteForEmail(ORG, "new@acme.test")).toBeNull();
  });

  it("claims an invitation exactly once", async () => {
    await inviteMember({ orgId: ORG, email: "new@acme.test", role: "admin", invitedBy: "u_founder" });
    expect(await claimInviteForEmail(ORG, "New@Acme.test")).toBe("admin");
    // The second sign-in gets nothing — which is what stops two concurrent
    // first sign-ins both being handed an admin invitation.
    expect(await claimInviteForEmail(ORG, "new@acme.test")).toBeNull();
    expect(await listPendingInvites(ORG)).toEqual([]);
  });

  it("returns null for an address nobody invited — the ordinary sign-in", async () => {
    expect(await claimInviteForEmail(ORG, "member@acme.test")).toBeNull();
  });

  it("never lets one org's invitation be claimed in another", async () => {
    await inviteMember({ orgId: ORG, email: "new@acme.test", role: "admin", invitedBy: "u_founder" });
    expect(await claimInviteForEmail(OTHER_ORG, "new@acme.test")).toBeNull();
    expect(await listPendingInvites(OTHER_ORG)).toEqual([]);
  });
});

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import type { McpAuthCtx } from "./mcp-suite-token";
import { createTestDatabase } from "../tests/pg";

vi.mock("server-only", () => ({}));

/**
 * The membership tools, against a real Postgres database.
 *
 * What is worth pinning here is the half specific to reaching membership
 * through MCP rather than through the People panel:
 *
 *  - the admin gate re-reads membership instead of trusting the token's
 *    180-day-old snapshot (the same gate the settings tools have, which is why
 *    it is worth proving it is actually wired up on THIS surface too);
 *  - the last-admin invariant survives the trip — an agent cannot lock an
 *    organization out of its own install, through either of the two doors;
 *  - a caller may name somebody by email, because that is what a caller has;
 *  - an invitation's one-time token comes back exactly once and a later read
 *    cannot produce it, because only its digest was stored.
 *
 * The invariant itself is tested in packages/shared (canChangeRole /
 * canSetActive) and the setters in members.test.ts — this file asserts that
 * these tools go through them rather than around them.
 */

const testDb = await createTestDatabase();
const previousAuthSecret = process.env.AUTH_SECRET;
process.env.AUTH_SECRET ??= "recall-mcp-members-test-secret";
const previousAppUrl = process.env.APP_URL;
process.env.APP_URL = "https://meet.acme.test";

const { applySchema, getDb } = await import("./db");
const { membersToolset } = await import("./mcp-members");
const { listPendingInvites } = await import("./members");

await applySchema();

const ORG = "org_acme_test";

const admin: McpAuthCtx = {
  userId: "u_admin",
  orgId: ORG,
  email: "admin@acme.test",
  role: "admin",
  clientName: "Claude",
  tokenId: "mct_admin",
};

/** A token minted while this user WAS an admin — the snapshot the gate must
 *  not trust. The database below says they are a plain member. */
const demoted: McpAuthCtx = {
  ...admin,
  userId: "u_member",
  email: "member@acme.test",
  tokenId: "mct_demoted",
};

function call(ctx: McpAuthCtx, name: string, args: Record<string, unknown> = {}) {
  const tool = membersToolset.find((t) => t.def.name === name);
  if (!tool) throw new Error(`no such tool: ${name}`);
  return tool.handler(ctx, args);
}

async function run(ctx: McpAuthCtx, name: string, args: Record<string, unknown> = {}) {
  const res = await call(ctx, name, args);
  return { res, json: res.isError ? null : JSON.parse(res.content[0].text) };
}

/** Add a second admin, so the last-admin rule stops refusing everything. */
async function addSecondAdmin() {
  await getDb()!`
    insert into users (id, email, name, org_id, role, created_at)
    values ('u_admin2', 'admin2@acme.test', 'Admin Two', ${ORG}, 'admin', '2026-03-01T00:00:00.000Z')`;
}

beforeEach(async () => {
  const db = getDb()!;
  await db.unsafe(`delete from users; delete from organizations; delete from user_invites;`);
  await db`insert into organizations (id, domain, name) values (${ORG}, 'acme.test', 'Acme')`;
  await db`
    insert into users (id, email, name, org_id, role, created_at) values
      ('u_admin', 'admin@acme.test', 'Admin', ${ORG}, 'admin', '2026-01-01T00:00:00.000Z'),
      ('u_member', 'member@acme.test', 'Member', ${ORG}, 'member', '2026-02-01T00:00:00.000Z')`;
});

afterAll(async () => {
  if (previousAuthSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previousAuthSecret;
  if (previousAppUrl === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = previousAppUrl;
  await testDb.drop();
});

describe("the manager gate re-reads membership", () => {
  it("refuses a read from a token minted before the demotion", async () => {
    const { res } = await run(demoted, "list_members");
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/manager/i);
  });

  it("refuses a member promoting THEMSELVES with a stale admin token", async () => {
    // Deliberately the escalation case rather than "demote the admin": the
    // last-admin rule would refuse that one on its own, so it would pass with
    // this gate removed and prove nothing. Promotion is unconditional in
    // canChangeRole — only the admin gate stands between a member and admin.
    const { res } = await run(demoted, "set_member_role", {
      member: "member@acme.test",
      role: "admin",
    });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/manager/i);
    const { json } = await run(admin, "list_members");
    expect(json.members.find((m: { id: string }) => m.id === "u_member").role).toBe("member");
  });

  it("refuses an address no door would let in, and creates nothing", async () => {
    const saved = process.env.ALLOWED_EMAIL_DOMAINS;
    process.env.ALLOWED_EMAIL_DOMAINS = "acme.test";
    try {
      const { res } = await run(admin, "invite_member", { email: "x@evil.test" });
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toBe(
        "x@evil.test cannot be invited: addresses at evil.test cannot sign in to this workspace. " +
          "This workspace admits addresses at acme.test. Nothing was created.",
      );
      const { json } = await run(admin, "list_members");
      expect(json.invites).toEqual([]);
    } finally {
      if (saved === undefined) delete process.env.ALLOWED_EMAIL_DOMAINS;
      else process.env.ALLOWED_EMAIL_DOMAINS = saved;
    }
  });

  it("refuses a deactivated admin, by name", async () => {
    await getDb()!`update users set deactivated_at = '2026-09-01T00:00:00.000Z' where id = 'u_admin'`;
    const { res } = await run(admin, "invite_member", { email: "new@acme.test" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/no longer active/i);
  });
});

describe("list_members", () => {
  it("reports members, and names the manager who cannot be removed", async () => {
    const { json } = await run(admin, "list_members");
    expect(json.members.map((m: { email: string }) => m.email)).toEqual([
      "admin@acme.test",
      "member@acme.test",
    ]);
    expect(json.you).toBe("u_admin");
    expect(json.onlyAdmin).toBe("u_admin");
  });

  it("stops naming an only manager once there are two", async () => {
    await addSecondAdmin();
    const { json } = await run(admin, "list_members");
    expect(json.onlyAdmin).toBeNull();
  });

  it("never returns a member's avatar bytes", async () => {
    await getDb()!`update users set image = 'data:image/png;base64,AAAA' where id = 'u_member'`;
    const { res, json } = await run(admin, "list_members");
    expect(json.members[1].email).toBe("member@acme.test");
    expect(res.content[0].text).not.toContain("base64");
  });
});

describe("the last-admin invariant survives the trip through MCP", () => {
  it("refuses to demote the only manager", async () => {
    const { res } = await run(admin, "set_member_role", {
      member: "admin@acme.test",
      role: "member",
    });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/only person who can manage/i);
  });

  it("refuses to deactivate the only manager — the same hole, the other door", async () => {
    const { res } = await run(admin, "set_member_active", {
      member: "admin@acme.test",
      active: false,
    });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/only person who can manage/i);
  });

  it("allows self-demotion once a second manager exists", async () => {
    await addSecondAdmin();
    const { json } = await run(admin, "set_member_role", {
      member: "admin@acme.test",
      role: "member",
    });
    expect(json.member.role).toBe("member");
    expect(json.self).toBe(true);
  });

  it("promotes, then lets the newly promoted admin be demoted again", async () => {
    const promoted = await run(admin, "set_member_role", {
      member: "member@acme.test",
      role: "admin",
    });
    expect(promoted.json.member.role).toBe("admin");
    const demotedAgain = await run(admin, "set_member_role", {
      member: "member@acme.test",
      role: "member",
    });
    expect(demotedAgain.json.member.role).toBe("member");
  });
});

describe("an agent cannot be made a manager", () => {
  it("refuses a manager calling set_member_role to promote the agent, and writes nothing", async () => {
    // The attack: an admin (or a prompt-injected client acting as one) hands an
    // agent identity the admin role, and the agent then reaches every admin-only
    // tool through the suite MCP server while reading untrusted text.
    await getDb()!`
      insert into users (id, email, name, org_id, role, kind, created_at)
      values ('u_agent', 'agent@acme.test', 'Agent', ${ORG}, 'member', 'agent', '2026-03-01T00:00:00.000Z')`;
    const { res } = await run(admin, "set_member_role", { member: "agent@acme.test", role: "admin" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/agent@acme\.test is an agent.*cannot be made a manager/);
    const [row] = await getDb()!<{ role: string }[]>`select role from users where id = 'u_agent'`;
    expect(row!.role).toBe("member");
  });
});

describe("naming somebody", () => {
  it("takes an email address, because that is what a caller has", async () => {
    const { json } = await run(admin, "set_member_role", {
      member: "MEMBER@ACME.TEST",
      role: "admin",
    });
    expect(json.member.id).toBe("u_member");
  });

  it("takes an id as well", async () => {
    const { json } = await run(admin, "set_member_active", { member: "u_member", active: false });
    expect(json.member.status).toBe("deactivated");
    expect(json.note).toMatch(/signed out/i);
  });

  it("says so when nobody matches", async () => {
    const { res } = await run(admin, "set_member_role", {
      member: "nobody@acme.test",
      role: "admin",
    });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/nobody/i);
  });

  it("distinguishes an invited address from an unknown one", async () => {
    await run(admin, "invite_member", { email: "pending@acme.test", role: "admin" });
    const { res } = await run(admin, "set_member_role", {
      member: "pending@acme.test",
      role: "member",
    });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/has not signed in yet/i);
  });
});

describe("invitations", () => {
  it("returns a usable link exactly once, and stores only the digest", async () => {
    const { json } = await run(admin, "invite_member", {
      email: "New@Acme.test",
      role: "admin",
    });
    expect(json.invite.email).toBe("new@acme.test");
    expect(json.invite.role).toBe("admin");
    expect(json.link).toBe(`https://meet.acme.test/signin?invite=${json.token}`);

    // The token itself is not recoverable from the database — only its digest
    // is there, which is what makes handing it back at creation time the only
    // way anybody ever gets it.
    const [stored] = await getDb()!<{ token_hash: string }[]>`
      select token_hash from user_invites where id = ${json.invite.id}`;
    expect(stored.token_hash).toBe(sha256Hex(json.token));
    expect(stored.token_hash).not.toBe(json.token);

    // And a later read does not carry it.
    const listed = await run(admin, "list_members");
    expect(listed.res.content[0].text).not.toContain(json.token);
  });

  it("re-inviting replaces the live invitation rather than erroring", async () => {
    const first = await run(admin, "invite_member", { email: "new@acme.test" });
    const second = await run(admin, "invite_member", { email: "new@acme.test" });
    expect(second.res.isError).toBeFalsy();
    expect(second.json.token).not.toBe(first.json.token);
    expect((await listPendingInvites(ORG)).map((i) => i.id)).toEqual([second.json.invite.id]);
  });

  it("defaults to member, and refuses a role that is not one", async () => {
    const { json } = await run(admin, "invite_member", { email: "new@acme.test" });
    expect(json.invite.role).toBe("member");
    const { res } = await run(admin, "invite_member", { email: "x@acme.test", role: "owner" });
    expect(res.isError).toBe(true);
  });

  it("wants an actual address", async () => {
    const { res } = await run(admin, "invite_member", { email: "not-an-address" });
    expect(res.isError).toBe(true);
  });

  it("revokes by id or by address, and says when there is nothing to revoke", async () => {
    const byId = await run(admin, "invite_member", { email: "a@acme.test" });
    const revokedById = await run(admin, "revoke_invitation", { invite: byId.json.invite.id });
    expect(revokedById.json.revoked.email).toBe("a@acme.test");

    await run(admin, "invite_member", { email: "b@acme.test" });
    const revokedByEmail = await run(admin, "revoke_invitation", { invite: "B@acme.test" });
    expect(revokedByEmail.json.revoked.email).toBe("b@acme.test");

    expect(await listPendingInvites(ORG)).toEqual([]);
    const { res } = await run(admin, "revoke_invitation", { invite: "b@acme.test" });
    expect(res.isError).toBe(true);
  });

  it("will not revoke another organization's invitation", async () => {
    const db = getDb()!;
    await db`insert into organizations (id, domain, name) values ('org_other', 'other.test', 'Other')`;
    await db`
      insert into user_invites (id, org_id, email, role, token_hash, invited_by, expires_at)
      values ('inv_other', 'org_other', 'someone@other.test', 'admin', 'digest', null,
              ${new Date(Date.now() + 86_400_000).toISOString()})`;

    const { res } = await run(admin, "revoke_invitation", { invite: "inv_other" });
    expect(res.isError).toBe(true);
    expect((await listPendingInvites("org_other")).map((i) => i.id)).toEqual(["inv_other"]);
  });
});

describe("external-directory mode", () => {
  // `lib/directory.ts`: with MEMBERSHIP_ADMIN_URL set, who is in is decided
  // elsewhere. The three doors that decide it close on this surface exactly
  // as they do on the settings routes; the in-app admin role stays local.
  const previous = process.env.MEMBERSHIP_ADMIN_URL;
  const ADMIN_URL = "https://acme.ai/admin/users";

  afterEach(() => {
    if (previous === undefined) delete process.env.MEMBERSHIP_ADMIN_URL;
    else process.env.MEMBERSHIP_ADMIN_URL = previous;
  });

  it("refuses invitations, revocations and (de)activation, naming the directory", async () => {
    process.env.MEMBERSHIP_ADMIN_URL = ADMIN_URL;
    await addSecondAdmin();
    for (const [name, args] of [
      ["invite_member", { email: "new@acme.test" }],
      ["revoke_invitation", { invite: "new@acme.test" }],
      ["set_member_active", { member: "member@acme.test", active: false }],
    ] as const) {
      const { res } = await run(admin, name, args);
      expect(res.isError, name).toBe(true);
      expect(res.content[0].text, name).toContain(ADMIN_URL);
    }
    expect(await listPendingInvites(ORG)).toEqual([]);
  });

  it("still lets a manager promote and demote — Arctic admin is about this product", async () => {
    process.env.MEMBERSHIP_ADMIN_URL = ADMIN_URL;
    const promoted = await run(admin, "set_member_role", { member: "member@acme.test", role: "admin" });
    expect(promoted.res.isError).toBeFalsy();
    expect(promoted.json.member.role).toBe("admin");
  });

  it("tells a non-admin they are a non-admin, not where the directory is", async () => {
    process.env.MEMBERSHIP_ADMIN_URL = ADMIN_URL;
    const { res } = await run(demoted, "invite_member", { email: "new@acme.test" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).not.toContain(ADMIN_URL);
  });
});

describe("Codefox Admin as the master for people", () => {
  // `lib/people-from-admin.ts`: with PEOPLE_MANAGED_BY=admin every member
  // write refuses, the role change too, naming Admin's People page. The tools
  // stay listed with their parameters; only the answer changes.
  const ADMIN_ENV: Record<string, string> = {
    PEOPLE_MANAGED_BY: "admin",
    CODEFOX_AUTH_ISSUER: "https://admin.example.test",
    CODEFOX_AUTH_ORIGIN: "https://admin.example.test",
    CODEFOX_AUTH_FEED_SECRET: "feed-secret",
    ACCESS_ENFORCEMENT: "enforce",
  };
  const previous = Object.fromEntries(Object.keys(ADMIN_ENV).map((k) => [k, process.env[k]]));
  const PEOPLE_URL = "https://admin.example.test/people";

  afterEach(() => {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("refuses invite, revoke, role and status changes, naming Codefox Admin's People page", async () => {
    Object.assign(process.env, ADMIN_ENV);
    await addSecondAdmin();
    for (const [name, args] of [
      ["invite_member", { email: "new@acme.test" }],
      ["revoke_invitation", { invite: "new@acme.test" }],
      ["set_member_role", { member: "member@acme.test", role: "admin" }],
      ["set_member_active", { member: "member@acme.test", active: false }],
    ] as const) {
      const { res } = await run(admin, name, args);
      expect(res.isError, name).toBe(true);
      expect(res.content[0].text, name).toContain(PEOPLE_URL);
    }
    expect(await listPendingInvites(ORG)).toEqual([]);
    const listed = await run(admin, "list_members");
    expect(listed.json.peopleManagedBy).toBe("admin");
  });

  it("leaves every door open when admin is refused beside Foxden Cloud's issuer", async () => {
    Object.assign(process.env, ADMIN_ENV, { CODEFOX_AUTH_ISSUER: "https://cloud.example.test/sso/inst_1" });
    const { res, json } = await run(admin, "set_member_role", { member: "member@acme.test", role: "admin" });
    expect(res.isError).toBeFalsy();
    expect(json.member.role).toBe("admin");
  });
});

describe("tool definitions", () => {
  it("marks the reads read-only and the writes not", () => {
    const byName = Object.fromEntries(membersToolset.map((t) => [t.def.name, t.def]));
    expect(byName.list_members.annotations?.readOnlyHint).toBe(true);
    for (const name of [
      "invite_member",
      "revoke_invitation",
      "set_member_role",
      "set_member_active",
    ]) {
      expect(byName[name].annotations?.readOnlyHint).toBe(false);
    }
  });

  it("keeps the membership vocabulary out of the meeting-contact one", () => {
    // `find_person` in mcp-tools.ts is a person you MET WITH. Nothing here may
    // be called person-anything, or a client has two tools that sound like the
    // same question and will pick the wrong one.
    for (const t of membersToolset) {
      expect(t.def.name).not.toMatch(/person/);
    }
  });
});

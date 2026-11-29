import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Invite-only admission (`ARCTIC_ADMISSION=members`) against a real Postgres.
 *
 * This is the gate Foxden Cloud leans on: Cloud's issuer confirms who a person
 * is for any Cloud account, so the only thing standing between a stranger with
 * a Google account and a customer's meetings is `admitIdentity` refusing an
 * address this box does not know. Each case pins one way in or one way out,
 * and that a refusal writes nothing.
 */

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const saved = {
  AUTH_SECRET: process.env.AUTH_SECRET,
  ARCTIC_ADMISSION: process.env.ARCTIC_ADMISSION,
  ADMIN_EMAILS: process.env.ADMIN_EMAILS,
};
process.env.AUTH_SECRET ??= "recall-admission-test-secret";

const { applySchema, getDb } = await import("./db");
const { admitIdentity } = await import("./admission");
const { inviteMember, revokeInvite } = await import("./members");

await applySchema();

const ORG = "org_acme_test";

async function seed(): Promise<void> {
  const db = getDb()!;
  await db`delete from users`;
  await db`delete from user_invites`;
  await db`delete from organizations`;
  await db`insert into organizations (id, domain, name) values (${ORG}, 'acme.test', 'Acme')`;
  await db`insert into users ${db([
    { id: "u_owner", email: "owner@acme.test", name: "Owner", org_id: ORG, role: "admin" },
    { id: "u_member", email: "member@acme.test", name: "Member", org_id: ORG, role: "member" },
  ])}`;
}

const noLink = vi.fn(async () => {});

async function admit(email: string) {
  return admitIdentity({ email, name: "Signing In" }, noLink);
}

async function userRow(email: string) {
  const [row] = await getDb()!<{ id: string; org_id: string; role: string }[]>`
    select id, org_id, role from users where email = ${email}`;
  return row ?? null;
}

async function orgIds(): Promise<string[]> {
  const rows = await getDb()!<{ id: string }[]>`select id from organizations order by id`;
  return rows.map((r) => r.id);
}

beforeEach(async () => {
  await seed();
  noLink.mockClear();
  process.env.ARCTIC_ADMISSION = "members";
  process.env.ADMIN_EMAILS = "owner@acme.test";
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (key === "AUTH_SECRET") continue;
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

afterAll(async () => {
  if (saved.AUTH_SECRET === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = saved.AUTH_SECRET;
  await testDb.drop();
});

describe("admitIdentity with ARCTIC_ADMISSION=members", () => {
  it("refuses an address the box does not know, and writes nothing", async () => {
    const before = await orgIds();
    expect(await admit("stranger@gmail.test")).toEqual({ ok: false, reason: "not_member" });
    expect(await userRow("stranger@gmail.test")).toBeNull();
    expect(await orgIds()).toEqual(before);
    expect(noLink).not.toHaveBeenCalled();
  });

  it("admits an invitee from another domain into the inviting org, with the invited role", async () => {
    await inviteMember({ orgId: ORG, email: "contractor@gmail.test", role: "admin", invitedBy: "u_owner" });
    const result = await admit("contractor@gmail.test");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.user).toMatchObject({ orgId: ORG, role: "admin" });
    expect(await userRow("contractor@gmail.test")).toMatchObject({ org_id: ORG, role: "admin" });
    // No stray org for the invitee's own domain.
    expect(await orgIds()).toEqual([ORG]);
    expect(noLink).toHaveBeenCalledTimes(1);
  });

  it("consumes the invitation, so it lets one person in once", async () => {
    await inviteMember({ orgId: ORG, email: "new@acme.test", role: "member", invitedBy: "u_owner" });
    expect((await admit("new@acme.test")).ok).toBe(true);
    const [invite] = await getDb()!<{ used_at: string | null }[]>`
      select used_at from user_invites where email = 'new@acme.test'`;
    expect(invite.used_at).not.toBeNull();
  });

  it("matches the invited address case-insensitively", async () => {
    await inviteMember({ orgId: ORG, email: "Mixed.Case@Other.test", role: "member", invitedBy: "u_owner" });
    const result = await admit("mixed.case@other.test");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.user.orgId).toBe(ORG);
  });

  it("refuses a revoked invitation", async () => {
    const { invite } = await inviteMember({ orgId: ORG, email: "gone@other.test", role: "member", invitedBy: "u_owner" });
    await revokeInvite(ORG, invite.id);
    expect(await admit("gone@other.test")).toEqual({ ok: false, reason: "not_member" });
    expect(await userRow("gone@other.test")).toBeNull();
  });

  it("refuses an expired invitation", async () => {
    await inviteMember({ orgId: ORG, email: "late@other.test", role: "member", invitedBy: "u_owner" });
    await getDb()!`update user_invites set expires_at = '2020-01-01T00:00:00.000Z' where email = 'late@other.test'`;
    expect(await admit("late@other.test")).toEqual({ ok: false, reason: "not_member" });
  });

  it("refuses an invitation that was already used", async () => {
    await inviteMember({ orgId: ORG, email: "twice@other.test", role: "member", invitedBy: "u_owner" });
    await getDb()!`update user_invites set used_at = now() where email = 'twice@other.test'`;
    expect(await admit("twice@other.test")).toEqual({ ok: false, reason: "not_member" });
  });

  it("lets an existing member in unchanged, without consuming an invitation elsewhere", async () => {
    await getDb()!`insert into organizations (id, domain, name) values ('org_beta_test', 'beta.test', 'Beta')`;
    await inviteMember({ orgId: "org_beta_test", email: "member@acme.test", role: "admin", invitedBy: null });
    const result = await admit("member@acme.test");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.user).toMatchObject({ id: "u_member", orgId: ORG, role: "member" });
    const [invite] = await getDb()!<{ used_at: string | null }[]>`
      select used_at from user_invites where email = 'member@acme.test'`;
    expect(invite.used_at).toBeNull();
  });

  it("refuses a deactivated member", async () => {
    await getDb()!`update users set deactivated_at = now() where id = 'u_member'`;
    expect(await admit("member@acme.test")).toEqual({ ok: false, reason: "deactivated" });
  });

  it("admits an ADMIN_EMAILS address with no account as admin of its own domain's org", async () => {
    await getDb()!`delete from users where id = 'u_owner'`;
    const result = await admit("owner@acme.test");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.user).toMatchObject({ orgId: ORG, role: "admin" });
  });

  it("creates the org for an ADMIN_EMAILS address whose domain has none yet", async () => {
    process.env.ADMIN_EMAILS = "founder@fresh.test";
    const result = await admit("founder@fresh.test");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.user).toMatchObject({ orgId: "org_fresh_test", role: "admin" });
  });

  it("lets an invitation decide the role over ADMIN_EMAILS", async () => {
    process.env.ADMIN_EMAILS = "boss@other.test";
    await inviteMember({ orgId: ORG, email: "boss@other.test", role: "member", invitedBy: "u_owner" });
    const result = await admit("boss@other.test");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.user).toMatchObject({ orgId: ORG, role: "member" });
  });

  it("creates the invitee's own domain org when an Admin-pushed invitation was filed there", async () => {
    // Codefox Admin files under orgIdForEmailDomain(invitee), which may not exist yet.
    await getDb()!`insert into user_invites (id, org_id, email, role, token_hash, expires_at)
      values ('inv_pushed', 'org_pushed_test', 'person@pushed.test', 'member', 'x', now() + interval '1 day')`;
    const result = await admit("person@pushed.test");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.user.orgId).toBe("org_pushed_test");
    expect(await orgIds()).toContain("org_pushed_test");
  });

  it("refuses an invitation naming an org that is neither present nor the invitee's own", async () => {
    await getDb()!`insert into user_invites (id, org_id, email, role, token_hash, expires_at)
      values ('inv_broken', 'org_missing', 'person@elsewhere.test', 'member', 'x', now() + interval '1 day')`;
    expect(await admit("person@elsewhere.test")).toEqual({ ok: false, reason: "not_member" });
    expect(await userRow("person@elsewhere.test")).toBeNull();
  });

  it("gives two concurrent first sign-ins one account and one claim", async () => {
    await inviteMember({ orgId: ORG, email: "racer@other.test", role: "member", invitedBy: "u_owner" });
    const [a, b] = await Promise.all([admit("racer@other.test"), admit("racer@other.test")]);
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) expect(a.user.id).toBe(b.user.id);
    const rows = await getDb()!`select id from users where email = 'racer@other.test'`;
    expect(rows).toHaveLength(1);
  });
});

describe("admitIdentity with admission open (unset)", () => {
  it("still provisions a stranger into their own domain's org, as before", async () => {
    delete process.env.ARCTIC_ADMISSION;
    const result = await admit("stranger@gmail.test");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.user).toMatchObject({ orgId: "org_gmail_test", role: "member" });
  });

  it("does not claim an invitation filed under another domain's org", async () => {
    delete process.env.ARCTIC_ADMISSION;
    await inviteMember({ orgId: ORG, email: "contractor@gmail.test", role: "admin", invitedBy: "u_owner" });
    const result = await admit("contractor@gmail.test");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.user).toMatchObject({ orgId: "org_gmail_test", role: "member" });
  });
});


describe("verified Admin organization on first sign-in", () => {
  it("places a new external-domain member in the signed organization", async () => {
    process.env.ARCTIC_ADMISSION = "open";
    const result = await admitIdentity({ email: "guest@gmail.test", orgId: ORG }, noLink);
    expect(result).toMatchObject({ ok: true, user: { orgId: ORG, role: "member" } });
    expect(await orgIds()).toEqual([ORG]);
  });

  it("keeps an existing user's local membership and role", async () => {
    process.env.ARCTIC_ADMISSION = "open";
    const result = await admitIdentity({ email: "owner@acme.test", orgId: "org_other" }, noLink);
    expect(result).toMatchObject({ ok: true, user: { orgId: ORG, role: "admin" } });
  });

  it("does not let a Cloud assertion bypass invite-only admission", async () => {
    const result = await admitIdentity({ email: "stranger@gmail.test", orgId: ORG }, noLink);
    expect(result).toEqual({ ok: false, reason: "not_member" });
    expect(await userRow("stranger@gmail.test")).toBeNull();
  });
});

describe("getUsersByEmails", () => {
  it("answers only for the given org, never an account in another tenant", async () => {
    const { getUsersByEmails } = await import("./db");
    const db = getDb()!;
    await db`insert into organizations (id, domain, name) values ('org_other_test', 'other.test', 'Other')`;
    await db`insert into users ${db([
      { id: "u_victim", email: "victim@other.test", name: "Victim", org_id: "org_other_test", role: "member" },
    ])}`;
    const rows = await getUsersByEmails(["member@acme.test", "victim@other.test"], ORG);
    expect(rows.map((r) => r.email)).toEqual(["member@acme.test"]);
  });
});

describe("two domains that derive the same org id", () => {
  // orgIdForDomain folds every non-alphanumeric run to `_`, so these collide.
  const FIRST = "foo.bar.test";
  const SECOND = "foo-bar.test";
  const SHARED_ORG = "org_foo_bar_test";

  async function seedFirst(): Promise<void> {
    const db = getDb()!;
    await db`insert into organizations (id, domain, name) values (${SHARED_ORG}, ${FIRST}, 'Foo')`;
    await db`insert into users ${db([
      { id: "u_foo", email: `owner@${FIRST}`, name: "Foo Owner", org_id: SHARED_ORG, role: "admin" },
    ])}`;
  }

  it("refuses the second domain in open admission, and writes no user", async () => {
    process.env.ARCTIC_ADMISSION = "open";
    await seedFirst();
    const result = await admit(`mallory@${SECOND}`);
    expect(result).toEqual({ ok: false, reason: "access_denied" });
    expect(await userRow(`mallory@${SECOND}`)).toBeNull();
  });

  it("still admits the domain the org is bound to", async () => {
    process.env.ARCTIC_ADMISSION = "open";
    await seedFirst();
    const result = await admit(`new@${FIRST}`);
    expect(result).toMatchObject({ ok: true, user: { orgId: SHARED_ORG } });
  });

  it("refuses the second domain's ADMIN_EMAILS entry under invite-only admission", async () => {
    await seedFirst();
    process.env.ADMIN_EMAILS = `boss@${SECOND}`;
    const result = await admit(`boss@${SECOND}`);
    expect(result).toEqual({ ok: false, reason: "access_denied" });
    expect(await userRow(`boss@${SECOND}`)).toBeNull();
  });

  it("refuses the second domain through the shared sign-in store as a refusal, not a failure", async () => {
    // RECALL_AUTH_IMPL=shared provisions through dbTenancyStore; createAuth
    // turns a ProvisionRefused into AccessDenied instead of a 500.
    await seedFirst();
    const { dbTenancyStore } = await import("@/lib/tenancy-store");
    const { provisionOrRefuse } = await import("@codefox/shared/tenancy");
    const store = dbTenancyStore({ allowedDomains: [SECOND], explicitOrgs: {}, adminEmails: [] });
    const user = await provisionOrRefuse(store, {
      email: `mallory@${SECOND}`, name: null, image: null,
      orgId: SHARED_ORG, orgDomain: SECOND, orgName: "Foo Bar", role: "member",
    });
    expect(user).toBeNull();
    expect(await userRow(`mallory@${SECOND}`)).toBeNull();
  });
});

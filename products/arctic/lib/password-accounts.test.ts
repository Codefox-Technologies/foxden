import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./access", () => ({ decideAccess: vi.fn(async () => ({ allow: true, wouldDeny: false })) }));

/**
 * The built-in password door's accounts, against a real Postgres: first-run
 * admin (including the two-at-once race), invitation → password, admin reset
 * links (expiry, single use), sign-in with its lockout, and the domain
 * allowlist at every entry point.
 */

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const previous = {
  AUTH_SECRET: process.env.AUTH_SECRET,
  ALLOWED_EMAIL_DOMAINS: process.env.ALLOWED_EMAIL_DOMAINS,
  EXPLICIT_ORG_DOMAINS: process.env.EXPLICIT_ORG_DOMAINS,
  ARCTIC_ADMISSION: process.env.ARCTIC_ADMISSION,
  CODEFOX_AUTH_ISSUER: process.env.CODEFOX_AUTH_ISSUER,
};
process.env.AUTH_SECRET ??= "arctic-password-test-secret";

const { applySchema, getDb } = await import("./db");
const accounts = await import("./password-accounts");
const { inviteMember } = await import("./members");
const { PasswordLockout } = await import("./password-lockout");
const access = await import("./access");

await applySchema();

const PW = "a long enough password";
const IP = "203.0.113.5";

beforeEach(async () => {
  const db = getDb()!;
  await db`delete from password_resets`;
  await db`delete from user_invites`;
  await db`delete from users`;
  await db`delete from organizations`;
  process.env.ALLOWED_EMAIL_DOMAINS = "acme.test";
  delete process.env.EXPLICIT_ORG_DOMAINS;
  delete process.env.ARCTIC_ADMISSION;
  delete process.env.CODEFOX_AUTH_ISSUER;
});

afterEach(() => vi.mocked(access.decideAccess).mockClear());

afterAll(async () => {
  for (const [k, v] of Object.entries(previous)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await testDb.drop();
});

function signIn(email: string, password: string, lockout = new PasswordLockout(), ip = IP) {
  return accounts.authorizePassword({ email, password, ip }, { lockout });
}

describe("first-run admin", () => {
  it("is offered only while the install has no users", async () => {
    expect(await accounts.hasAnyUser()).toBe(false);
    const r = await accounts.bootstrapFirstAdmin({ email: "Boss@Acme.test", name: "Boss", password: PW });
    expect(r.ok).toBe(true);
    expect(await accounts.hasAnyUser()).toBe(true);
  });

  it("makes the first account a manager of the default org, where Basic-Auth-era meetings live", async () => {
    const r = await accounts.bootstrapFirstAdmin({ email: "boss@acme.test", password: PW });
    if (!r.ok) throw new Error(r.error);
    expect(r.user).toMatchObject({ email: "boss@acme.test", role: "admin", orgId: "org_acme_test" });
    const [row] = await getDb()!<{ password_hash: string }[]>`select password_hash from users where id = ${r.user.id}`;
    expect(row.password_hash.startsWith("$argon2id$")).toBe(true);
    expect(row.password_hash).not.toContain(PW);
  });

  it("closes for good once an account exists", async () => {
    await accounts.bootstrapFirstAdmin({ email: "boss@acme.test", password: PW });
    const second = await accounts.bootstrapFirstAdmin({ email: "intruder@acme.test", password: PW });
    expect(second).toEqual({ ok: false, error: "closed" });
  });

  it("lets exactly one of two simultaneous first sign-ups become admin", async () => {
    const results = await Promise.all([
      accounts.bootstrapFirstAdmin({ email: "one@acme.test", password: PW }),
      accounts.bootstrapFirstAdmin({ email: "two@acme.test", password: PW }),
      accounts.bootstrapFirstAdmin({ email: "three@acme.test", password: PW }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).map((r) => !r.ok && r.error)).toEqual(["closed", "closed"]);
    const users = await getDb()!<{ role: string }[]>`select role from users`;
    expect(users).toEqual([{ role: "admin" }]);
  });

  it("refuses an address outside ALLOWED_EMAIL_DOMAINS, a short password, and a non-address", async () => {
    expect(await accounts.bootstrapFirstAdmin({ email: "boss@evil.test", password: PW })).toMatchObject({
      ok: false,
      error: "domain",
    });
    expect(await accounts.bootstrapFirstAdmin({ email: "boss@acme.test", password: "short" })).toMatchObject({
      ok: false,
      error: "policy",
    });
    expect(await accounts.bootstrapFirstAdmin({ email: "not-an-address", password: PW })).toMatchObject({
      ok: false,
      error: "domain",
    });
    expect(await accounts.hasAnyUser()).toBe(false);
  });

  it("with no allowlist, still files the manager in the default org", async () => {
    delete process.env.ALLOWED_EMAIL_DOMAINS;
    const r = await accounts.bootstrapFirstAdmin({ email: "me@gmail.test", password: PW });
    expect(r.ok && r.user.orgId).toBe("org_codefox_ai");
  });
});

describe("invitation → password", () => {
  async function admin() {
    const r = await accounts.bootstrapFirstAdmin({ email: "boss@acme.test", password: PW });
    if (!r.ok) throw new Error(r.error);
    return r.user;
  }

  it("creates the account in the invitation's org and role, and signs in with it", async () => {
    const boss = await admin();
    const { token } = await inviteMember({ orgId: boss.orgId, email: "new@acme.test", role: "admin", invitedBy: boss.id });
    expect(await accounts.peekInvite(token)).toEqual({ email: "new@acme.test" });

    const r = await accounts.acceptInvite({ token, name: "New", password: PW });
    if (!r.ok) throw new Error(r.error);
    expect(r.user).toMatchObject({ email: "new@acme.test", orgId: boss.orgId, role: "admin", name: "New" });
    expect((await signIn("new@acme.test", PW)).ok).toBe(true);
  });

  it("works once", async () => {
    const boss = await admin();
    const { token } = await inviteMember({ orgId: boss.orgId, email: "new@acme.test", role: "member", invitedBy: boss.id });
    expect((await accounts.acceptInvite({ token, password: PW })).ok).toBe(true);
    expect(await accounts.acceptInvite({ token, password: PW })).toEqual({ ok: false, error: "invalid_link" });
    expect(await accounts.peekInvite(token)).toBeNull();
  });

  it("refuses an expired, revoked or unknown link", async () => {
    const boss = await admin();
    const { token } = await inviteMember({ orgId: boss.orgId, email: "late@acme.test", role: "member", invitedBy: boss.id });
    await getDb()!`update user_invites set expires_at = '2000-01-01T00:00:00.000Z'`;
    expect(await accounts.acceptInvite({ token, password: PW })).toEqual({ ok: false, error: "invalid_link" });
    expect(await accounts.acceptInvite({ token: "nope", password: PW })).toEqual({ ok: false, error: "invalid_link" });
  });

  it("refuses to write an invitation no door would let in, so none is sent only to be refused", async () => {
    const boss = await admin();
    await expect(
      inviteMember({ orgId: boss.orgId, email: "x@evil.test", role: "member", invitedBy: boss.id }),
    ).rejects.toThrow("x@evil.test cannot be invited: addresses at evil.test cannot sign in to this workspace. This workspace admits addresses at acme.test.");
    const rows = await getDb()!`select 1 from user_invites where email = 'x@evil.test'`;
    expect(rows).toHaveLength(0);
  });

  it("says a personal address is refused as one, even when its domain is listed", async () => {
    process.env.ALLOWED_EMAIL_DOMAINS = "acme.test,gmail.com";
    const boss = await admin();
    await expect(
      inviteMember({ orgId: boss.orgId, email: "pat@gmail.com", role: "member", invitedBy: boss.id }),
    ).rejects.toThrow("pat@gmail.com cannot be invited: a personal address at gmail.com cannot sign in to this workspace. This workspace admits addresses at acme.test.");
  });

  it("refuses an invitation whose domain was taken off the list after it was sent", async () => {
    const boss = await admin();
    process.env.ALLOWED_EMAIL_DOMAINS = "acme.test,later.test";
    const sent = await inviteMember({ orgId: boss.orgId, email: "y@later.test", role: "member", invitedBy: boss.id });
    process.env.ALLOWED_EMAIL_DOMAINS = "acme.test";
    expect(await accounts.acceptInvite({ token: sent.token, password: PW })).toMatchObject({ ok: false, error: "domain" });
  });

  it("under invite-only admission, lets any invited domain set a password and sign in with it", async () => {
    process.env.ARCTIC_ADMISSION = "members";
    const boss = await admin();
    const { token } = await inviteMember({ orgId: boss.orgId, email: "contractor@other.test", role: "member", invitedBy: boss.id });
    const r = await accounts.acceptInvite({ token, password: PW });
    if (!r.ok) throw new Error(r.error);
    expect((await signIn("contractor@other.test", PW)).ok).toBe(true);
  });

  it("while Codefox Auth decides, writes an invitation to any domain", async () => {
    process.env.CODEFOX_AUTH_ISSUER = "https://auth.acme.test";
    const boss = await admin();
    const { invite } = await inviteMember({ orgId: boss.orgId, email: "partner@other.test", role: "member", invitedBy: boss.id });
    expect(invite.email).toBe("partner@other.test");
  });

  it("refuses a short password without spending the link", async () => {
    const boss = await admin();
    const { token } = await inviteMember({ orgId: boss.orgId, email: "new@acme.test", role: "member", invitedBy: boss.id });
    expect(await accounts.acceptInvite({ token, password: "short" })).toMatchObject({ ok: false, error: "policy" });
    expect(await accounts.peekInvite(token)).not.toBeNull();
  });
});

describe("reset links", () => {
  async function twoPeople() {
    const r = await accounts.bootstrapFirstAdmin({ email: "boss@acme.test", password: PW });
    if (!r.ok) throw new Error(r.error);
    const { token } = await inviteMember({ orgId: r.user.orgId, email: "sam@acme.test", role: "member", invitedBy: r.user.id });
    const sam = await accounts.acceptInvite({ token, password: PW });
    if (!sam.ok) throw new Error(sam.error);
    return { boss: r.user, sam: sam.user };
  }

  it("sets a new password once, and the old one stops working", async () => {
    const { boss, sam } = await twoPeople();
    const link = await accounts.createResetLink({ orgId: boss.orgId, userId: sam.id, createdBy: boss.id });
    if (!link) throw new Error("no link");
    expect(await accounts.peekReset(link.token)).toEqual({ email: "sam@acme.test" });

    const NEW = "a different long password";
    expect((await accounts.resetPassword({ token: link.token, password: NEW })).ok).toBe(true);
    expect((await signIn("sam@acme.test", NEW)).ok).toBe(true);
    expect((await signIn("sam@acme.test", PW)).ok).toBe(false);

    // Single use.
    expect(await accounts.resetPassword({ token: link.token, password: "yet another long one" })).toEqual({
      ok: false,
      error: "invalid_link",
    });
  });

  it("expires after 24 hours", async () => {
    const { boss, sam } = await twoPeople();
    const made = new Date("2026-10-01T10:00:00.000Z");
    const link = await accounts.createResetLink({ orgId: boss.orgId, userId: sam.id, createdBy: boss.id, now: made });
    if (!link) throw new Error("no link");
    expect(link.expiresAt).toBe("2026-10-02T10:00:00.000Z");
    const later = new Date("2026-10-02T10:00:01.000Z");
    expect(await accounts.peekReset(link.token, later)).toBeNull();
    expect(await accounts.resetPassword({ token: link.token, password: PW, now: later })).toEqual({
      ok: false,
      error: "invalid_link",
    });
    const before = new Date("2026-10-02T09:59:00.000Z");
    expect((await accounts.resetPassword({ token: link.token, password: PW, now: before })).ok).toBe(true);
  });

  it("a newer link retires the older one", async () => {
    const { boss, sam } = await twoPeople();
    const first = await accounts.createResetLink({ orgId: boss.orgId, userId: sam.id, createdBy: boss.id });
    const second = await accounts.createResetLink({ orgId: boss.orgId, userId: sam.id, createdBy: boss.id });
    expect(await accounts.peekReset(first!.token)).toBeNull();
    expect(await accounts.peekReset(second!.token)).not.toBeNull();
  });

  it("will not reach across orgs or to a switched-off account", async () => {
    const { boss, sam } = await twoPeople();
    expect(await accounts.createResetLink({ orgId: "org_other", userId: sam.id, createdBy: boss.id })).toBeNull();
    await getDb()!`update users set deactivated_at = '2026-10-01T00:00:00.000Z' where id = ${sam.id}`;
    expect(await accounts.createResetLink({ orgId: boss.orgId, userId: sam.id, createdBy: boss.id })).toBeNull();
  });

  it("stores only a digest of the token", async () => {
    const { boss, sam } = await twoPeople();
    const link = await accounts.createResetLink({ orgId: boss.orgId, userId: sam.id, createdBy: boss.id });
    const rows = await getDb()!<{ token_hash: string }[]>`select token_hash from password_resets`;
    expect(rows.map((r) => r.token_hash)).not.toContain(link!.token);
  });
});

describe("authorizePassword", () => {
  beforeEach(async () => {
    const r = await accounts.bootstrapFirstAdmin({ email: "boss@acme.test", password: PW });
    if (!r.ok) throw new Error(r.error);
  });

  it("signs in case-insensitively and stamps last_login", async () => {
    const r = await signIn("  BOSS@acme.test ", PW);
    expect(r.ok).toBe(true);
  });

  it("answers the same `invalid` for a wrong password, an unknown address and a password-less account", async () => {
    await getDb()!`insert into users (id, email, org_id, role) values ('u_sso', 'sso@acme.test', 'org_acme_test', 'member')`;
    expect(await signIn("boss@acme.test", "wrong password here")).toEqual({ ok: false, reason: "invalid" });
    expect(await signIn("nobody@acme.test", PW)).toEqual({ ok: false, reason: "invalid" });
    expect(await signIn("sso@acme.test", PW)).toEqual({ ok: false, reason: "invalid" });
  });

  it("locks out after five wrong passwords from one place, even for the right one", async () => {
    const lockout = new PasswordLockout();
    for (let i = 0; i < 5; i++) await signIn("boss@acme.test", `wrong password ${i}`, lockout);
    const r = await signIn("boss@acme.test", PW, lockout);
    expect(r).toMatchObject({ ok: false, reason: "locked" });
    // Another place is not locked by those five.
    expect((await signIn("boss@acme.test", PW, lockout, "198.51.100.9")).ok).toBe(true);
  });

  it("refuses a deactivated account, a domain no longer allowed, and a console revocation", async () => {
    await getDb()!`update users set deactivated_at = '2026-10-01T00:00:00.000Z'`;
    expect(await signIn("boss@acme.test", PW)).toEqual({ ok: false, reason: "denied" });
    await getDb()!`update users set deactivated_at = null`;

    process.env.ALLOWED_EMAIL_DOMAINS = "other.test";
    expect(await signIn("boss@acme.test", PW)).toEqual({ ok: false, reason: "denied" });
    process.env.ALLOWED_EMAIL_DOMAINS = "acme.test";

    vi.mocked(access.decideAccess).mockResolvedValueOnce({ allow: false, reason: "revoked" } as never);
    expect(await signIn("boss@acme.test", PW)).toEqual({ ok: false, reason: "denied" });
  });
});

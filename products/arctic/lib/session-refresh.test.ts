import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./access", () => ({ decideAccess: vi.fn(async () => ({ allow: true, wouldDeny: false })) }));

/**
 * A password change signs the person out everywhere: the `jwt` callback
 * (`refreshSessionToken`) refuses every session that signed in before
 * `users.password_set_at`, against a real Postgres.
 */

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const previous = { AUTH_SECRET: process.env.AUTH_SECRET, ALLOWED_EMAIL_DOMAINS: process.env.ALLOWED_EMAIL_DOMAINS };
process.env.AUTH_SECRET ??= "arctic-session-refresh-test-secret";
process.env.ALLOWED_EMAIL_DOMAINS = "acme.test";

const { applySchema, getDb } = await import("./db");
const accounts = await import("./password-accounts");
const { inviteMember } = await import("./members");
const { refreshSessionToken, sessionPredatesCredentials } = await import("./session-refresh");

await applySchema();

const PW = "a long enough password";
const T0 = Date.parse("2026-10-01T10:00:00.000Z");
const HOUR = 3_600_000;

async function people() {
  const boss = await accounts.bootstrapFirstAdmin({ email: "boss@acme.test", password: PW });
  if (!boss.ok) throw new Error(boss.error);
  const { token } = await inviteMember({ orgId: boss.user.orgId, email: "sam@acme.test", role: "member", invitedBy: boss.user.id });
  const sam = await accounts.acceptInvite({ token, password: PW });
  if (!sam.ok) throw new Error(sam.error);
  // Both accounts' passwords were set "long ago", before any session below.
  await getDb()!`update users set password_set_at = ${new Date(T0 - 24 * HOUR).toISOString()}`;
  return { boss: boss.user, sam: sam.user };
}

/** A session as the `jwt` callback leaves it after signing in at `at`. */
async function signedInAt(email: string, at: number) {
  const token = await refreshSessionToken({ email }, { signingIn: true, now: at });
  if (!token) throw new Error("sign-in refused");
  return token;
}

async function resetAt(userId: string, orgId: string, at: number, password: string) {
  const link = await accounts.createResetLink({ orgId, userId, createdBy: null, now: new Date(at) });
  const r = await accounts.resetPassword({ token: link!.token, password, now: new Date(at) });
  if (!r.ok) throw new Error(r.error);
}

beforeEach(async () => {
  const db = getDb()!;
  await db`delete from password_resets`;
  await db`delete from user_invites`;
  await db`delete from users`;
  await db`delete from organizations`;
});

afterAll(async () => {
  for (const [k, v] of Object.entries(previous)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await testDb.drop();
});

describe("a password reset signs the person out everywhere", () => {
  it("refuses a session that signed in before the reset", async () => {
    const { sam } = await people();
    const before = await signedInAt("sam@acme.test", T0);
    expect(await refreshSessionToken({ ...before }, { signingIn: false })).not.toBeNull();

    await resetAt(sam.id, sam.orgId, T0 + HOUR, "a brand new long password");
    expect(await refreshSessionToken({ ...before }, { signingIn: false })).toBeNull();
  });

  it("keeps a session that signed in after the reset", async () => {
    const { sam } = await people();
    await resetAt(sam.id, sam.orgId, T0 + HOUR, "a brand new long password");
    const after = await signedInAt("sam@acme.test", T0 + 2 * HOUR);
    const refreshed = await refreshSessionToken({ ...after }, { signingIn: false });
    expect(refreshed).toMatchObject({ userId: sam.id, authedAt: T0 + 2 * HOUR });
  });

  it("leaves everybody else's sessions alone", async () => {
    const { boss, sam } = await people();
    const bossSession = await signedInAt("boss@acme.test", T0);
    await resetAt(sam.id, sam.orgId, T0 + HOUR, "a brand new long password");
    expect(await refreshSessionToken({ ...bossSession }, { signingIn: false })).toMatchObject({ userId: boss.id });
  });

  it("refuses a session with no sign-in time once the password has changed", async () => {
    const { sam } = await people();
    await resetAt(sam.id, sam.orgId, T0 + HOUR, "a brand new long password");
    expect(await refreshSessionToken({ email: "sam@acme.test" }, { signingIn: false })).toBeNull();
  });

  it("still ends a deactivated person's session", async () => {
    await people();
    const s = await signedInAt("sam@acme.test", T0);
    await getDb()!`update users set deactivated_at = ${new Date(T0).toISOString()} where email = 'sam@acme.test'`;
    expect(await refreshSessionToken({ ...s }, { signingIn: false })).toBeNull();
  });
});

// Suite sign-out (amendment S3): Arctic's sessions are JWTs, so Admin's back channel lists the `sid` and the `jwt`
// callback refuses every session carrying it (the live test found Arctic staying signed in).
describe("a suite sign-out ends the sessions of that browser", () => {
  it("refuses a session whose sid Admin signed out, and leaves another sid and a session with none alone", async () => {
    await people();
    await getDb()!`delete from codefox_signed_out`;
    const signedOut = { ...(await signedInAt("sam@acme.test", T0)), codefoxSid: "sid_gone" };
    const other = { ...(await signedInAt("sam@acme.test", T0)), codefoxSid: "sid_live" };
    const password = await signedInAt("boss@acme.test", T0);
    expect(await refreshSessionToken({ ...signedOut }, { signingIn: false })).not.toBeNull();

    const { recordCodefoxSignOut } = await import("./codefox-signout");
    await recordCodefoxSignOut("sid_gone");
    expect(await refreshSessionToken({ ...signedOut }, { signingIn: false })).toBeNull();
    expect(await refreshSessionToken({ ...other }, { signingIn: false })).toMatchObject({ codefoxSid: "sid_live" });
    expect(await refreshSessionToken({ ...password }, { signingIn: false })).not.toBeNull();
  });
});

describe("sessionPredatesCredentials", () => {
  const changed = "2026-10-01T10:00:00.000Z";
  it("is false for an account whose password never changed", () => {
    expect(sessionPredatesCredentials(T0, null)).toBe(false);
    expect(sessionPredatesCredentials(undefined, null)).toBe(false);
  });
  it("compares the sign-in time with the change, to the millisecond", () => {
    expect(sessionPredatesCredentials(T0 - 1, changed)).toBe(true);
    expect(sessionPredatesCredentials(T0, changed)).toBe(false);
    expect(sessionPredatesCredentials(T0 + 1, changed)).toBe(false);
  });
  it("fails closed on a session with no sign-in time", () => {
    expect(sessionPredatesCredentials(undefined, changed)).toBe(true);
    expect(sessionPredatesCredentials("yesterday", changed)).toBe(true);
  });
});

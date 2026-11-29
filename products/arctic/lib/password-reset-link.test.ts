import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { linkTtlHours } from "@codefox/shared/auth/link-token.ts";

vi.mock("server-only", () => ({}));
vi.mock("./access", () => ({ decideAccess: vi.fn(async () => ({ allow: true, wouldDeny: false })) }));

/**
 * The operator's recovery CLI (`scripts/reset-link.mjs`) core, against a real
 * Postgres: a link for an existing account, the first admin on an empty
 * install, and every refusal. The links it prints are spent by the same
 * `resetPassword` the People page's links are.
 */

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const saved = { ...process.env };
process.env.AUTH_SECRET ??= "arctic-reset-link-test-secret";

const { applySchema, getDb } = await import("./db");
const accounts = await import("./password-accounts");
const core = await import("./password-reset-link.mjs");
const { PasswordLockout } = await import("./password-lockout");
const { passwordConfigured } = await import("./deployment");
const tenancy = await import("./tenancy");

await applySchema();

const PW = "a long enough password";
const ENV = {
  DATABASE_URL: "postgres://box/arctic",
  AUTH_SECRET: "secret",
  ALLOWED_EMAIL_DOMAINS: "acme.test",
  APP_URL: "https://meet.acme.test/",
};

function db() {
  return getDb()!;
}

function linkFor(email: string, env: Record<string, string | undefined> = ENV, now?: Date) {
  return core.resetLinkForEmail(db(), { email, env, now });
}

function tokenOf(url: string): string {
  return new URL(url, "https://x").searchParams.get("reset")!;
}

beforeEach(async () => {
  await db()`delete from password_resets`;
  await db()`delete from user_invites`;
  await db()`delete from users`;
  await db()`delete from organizations`;
  process.env.ALLOWED_EMAIL_DOMAINS = "acme.test";
  delete process.env.EXPLICIT_ORG_DOMAINS;
});

afterAll(async () => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  await testDb.drop();
});

describe("resetLinkForEmail", () => {
  it("prints a working link for an existing account, on APP_URL", async () => {
    await accounts.bootstrapFirstAdmin({ email: "boss@acme.test", password: PW });
    const r = await linkFor("  BOSS@acme.test ");
    if (!r.ok) throw new Error(r.message);
    expect(r).toMatchObject({ ok: true, email: "boss@acme.test", createdAdmin: false, hasBase: true });
    expect(r.url).toMatch(/^https:\/\/meet\.acme\.test\/signin\?reset=[A-Za-z0-9_-]{43}$/);

    const NEW = "the recovered long password";
    expect((await accounts.resetPassword({ token: tokenOf(r.url), password: NEW })).ok).toBe(true);
    const signIn = await accounts.authorizePassword(
      { email: "boss@acme.test", password: NEW, ip: "203.0.113.1" },
      { lockout: new PasswordLockout() },
    );
    expect(signIn.ok).toBe(true);
  });

  it("rescues an account that never had a password (SSO taken away)", async () => {
    await db()`insert into organizations (id, domain, name) values ('org_acme_test', 'acme.test', 'Acme')`;
    await db()`insert into users (id, email, org_id, role) values ('u_sso', 'sso@acme.test', 'org_acme_test', 'admin')`;
    const r = await linkFor("sso@acme.test");
    if (!r.ok) throw new Error(r.message);
    expect((await accounts.resetPassword({ token: tokenOf(r.url), password: PW })).ok).toBe(true);
  });

  it("is single use, retires an earlier link, and stores only a digest", async () => {
    await accounts.bootstrapFirstAdmin({ email: "boss@acme.test", password: PW });
    const first = await linkFor("boss@acme.test");
    const second = await linkFor("boss@acme.test");
    if (!first.ok || !second.ok) throw new Error("no link");
    expect(await accounts.peekReset(tokenOf(first.url))).toBeNull();
    expect(await accounts.peekReset(tokenOf(second.url))).toEqual({ email: "boss@acme.test" });
    const hashes = (await db()<{ token_hash: string }[]>`select token_hash from password_resets`).map((h) => h.token_hash);
    expect(hashes).not.toContain(second.token);
    expect(hashes).toContain(core.resetTokenHash(second.token));
    expect((await accounts.resetPassword({ token: second.token, password: PW })).ok).toBe(true);
    expect((await accounts.resetPassword({ token: second.token, password: PW })).ok).toBe(false);
  });

  it("expires after 24 hours, like the People page's links", async () => {
    await accounts.bootstrapFirstAdmin({ email: "boss@acme.test", password: PW });
    const made = new Date("2026-10-01T10:00:00.000Z");
    const r = await linkFor("boss@acme.test", ENV, made);
    if (!r.ok) throw new Error(r.message);
    expect(r.expiresAt).toBe("2026-10-02T10:00:00.000Z");
    expect(await accounts.peekReset(r.token, new Date("2026-10-02T10:00:01.000Z"))).toBeNull();
  });

  it("creates the first manager on an empty install, in the default org, with no password until the link sets one", async () => {
    const r = await linkFor("founder@acme.test");
    if (!r.ok) throw new Error(r.message);
    expect(r.createdAdmin).toBe(true);
    const [u] = await db()<{ role: string; org_id: string; password_hash: string | null }[]>`
      select role, org_id, password_hash from users where email = 'founder@acme.test'`;
    expect(u).toEqual({ role: "admin", org_id: "org_acme_test", password_hash: null });
    // The first-run form is closed now; the link is the way in.
    expect(await accounts.bootstrapFirstAdmin({ email: "other@acme.test", password: PW })).toEqual({
      ok: false,
      error: "closed",
    });
    expect((await accounts.resetPassword({ token: r.token, password: PW })).ok).toBe(true);
  });

  it("creates exactly one manager when racing the first-run form", async () => {
    const [cli, form] = await Promise.all([
      linkFor("cli@acme.test"),
      accounts.bootstrapFirstAdmin({ email: "form@acme.test", password: PW }),
    ]);
    const admins = await db()<{ email: string }[]>`select email from users where role = 'admin'`;
    expect(admins).toHaveLength(1);
    expect(cli.ok !== form.ok).toBe(true);
  });

  it("refuses an unknown address once the install has accounts", async () => {
    await accounts.bootstrapFirstAdmin({ email: "boss@acme.test", password: PW });
    expect(await linkFor("stranger@acme.test")).toMatchObject({ ok: false, error: "no_account" });
    expect(await db()`select 1 from users where email = 'stranger@acme.test'`).toHaveLength(0);
  });

  it("refuses a switched-off account, a disallowed domain, a non-address, and a box with the door off", async () => {
    await accounts.bootstrapFirstAdmin({ email: "boss@acme.test", password: PW });
    await db()`update users set deactivated_at = '2026-10-01T00:00:00.000Z'`;
    expect(await linkFor("boss@acme.test")).toMatchObject({ ok: false, error: "deactivated" });
    expect(await linkFor("x@evil.test")).toMatchObject({ ok: false, error: "domain" });
    expect(await linkFor("nope")).toMatchObject({ ok: false, error: "email" });
    expect(await linkFor("boss@acme.test", { ...ENV, ARCTIC_PASSWORD_SIGNIN: "off" })).toMatchObject({
      ok: false,
      error: "door_off",
    });
    expect(await linkFor("boss@acme.test", { ...ENV, AUTH_GOOGLE_ID: "g" })).toMatchObject({
      ok: false,
      error: "door_off",
    });
    expect(await db()`select 1 from password_resets`).toHaveLength(0);
  });

  it("prints a bare path when APP_URL is unset", async () => {
    await accounts.bootstrapFirstAdmin({ email: "boss@acme.test", password: PW });
    const r = await linkFor("boss@acme.test", { ...ENV, APP_URL: undefined });
    expect(r).toMatchObject({ ok: true, hasBase: false });
    expect(r.ok && r.url.startsWith("/signin?reset=")).toBe(true);
  });
});

describe("the CLI's env readers agree with the app's", () => {
  const ENVS: Record<string, string | undefined>[] = [
    {},
    { DATABASE_URL: "postgres://x", AUTH_SECRET: "s" },
    { DATABASE_URL: "postgres://x", AUTH_SECRET: "s", AUTH_GOOGLE_ID: "g" },
    { DATABASE_URL: "postgres://x", AUTH_SECRET: "s", AUTH_OIDC_ID: "a", ARCTIC_PASSWORD_SIGNIN: " ON " },
    { DATABASE_URL: "postgres://x", NEXTAUTH_SECRET: "s", CODEFOX_AUTH_ISSUER: "https://auth.codefox.ai" },
    { DATABASE_URL: "postgres://x", AUTH_SECRET: "s", ARCTIC_PASSWORD_SIGNIN: "off" },
    { DATABASE_URL: "postgres://x", AUTH_SECRET: "s", RECALL_AUTH_IMPL: "shared" },
    { DATABASE_URL: "  ", AUTH_SECRET: "s" },
  ];

  it("passwordDoorOn matches passwordConfigured", () => {
    for (const env of ENVS) expect(core.passwordDoorOn(env), JSON.stringify(env)).toBe(passwordConfigured(env));
  });

  it("defaultOrgFor and isDomainAllowedIn match lib/tenancy", () => {
    for (const env of [
      { ALLOWED_EMAIL_DOMAINS: "Acme.test, beta.io" },
      { ALLOWED_EMAIL_DOMAINS: "acme.test", EXPLICIT_ORG_DOMAINS: "acme.test=org_acme" },
      {},
    ] as Record<string, string | undefined>[]) {
      delete process.env.ALLOWED_EMAIL_DOMAINS;
      delete process.env.EXPLICIT_ORG_DOMAINS;
      Object.assign(process.env, env);
      expect(core.defaultOrgFor(env)).toEqual({ domain: tenancy.defaultDomain(), orgId: tenancy.defaultOrgId() });
      for (const email of ["a@acme.test", "a@beta.io", "a@evil.test", "a@acme.test@evil.test"]) {
        expect(core.isDomainAllowedIn(env, email), `${JSON.stringify(env)} ${email}`).toBe(tenancy.isDomainAllowed(email));
      }
    }
  });
});

describe("RESET_TTL_HOURS", () => {
  // The .mjs stays plain JS (bare node in the container, no TS), so it keeps
  // its own constant; this pins it to the suite's record of link lifetimes.
  it("is the lifetime the shared link-token table records for Arctic", () => {
    expect(core.RESET_TTL_HOURS).toBe(linkTtlHours("arcticPasswordReset"));
  });
});

import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { ownerUrl } from "./owner";

// The owner, as the box's .env names it. env() reads it once, and nothing in
// this file has read it yet. No sign-in provider is configured in this suite,
// so the password is the only door: the instance the smoke test found.
process.env.SEED_OWNER_EMAIL = "Owner@Meridian.test";

/**
 * A password-only install lets its first owner and its invitees in from the
 * browser (FNC-508, the smoke test). What is proved is the deploy's
 * own path: the migrate one-shot prints the setup link with only the
 * environment compose hands it, the link makes the owner the admin once, and
 * an invitation link then lets a teammate in with the invited role.
 *
 * The fresh database is created and dropped by this file; its name extends
 * the suite's, so the guards still read it as a test database.
 */
describe("password onboarding", () => {
  const CRM = fileURLToPath(new URL("../..", import.meta.url));
  const run = promisify(execFile);
  // The owner's: the fresh database is made, migrated and dropped as the
  // compose migrate one-shot would (tests/integration/owner.ts).
  const suiteUrl = ownerUrl();
  const freshName = `${new URL(suiteUrl).pathname.slice(1)}_onboarding`;
  const freshUrl = Object.assign(new URL(suiteUrl), { pathname: `/${freshName}` }).toString();

  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let onboarding: typeof import("@/modules/auth/onboarding");
  let auth: typeof import("@/modules/auth/service");
  let members: typeof import("@/modules/auth/members");
  let freshSql: postgres.Sql;
  let fresh: typeof import("@/db/client").db;

  /** The compose migrate one-shot: its argv and exactly the environment docker-compose.deploy.yml passes it. */
  async function firstStart(extra: Record<string, string> = {}): Promise<string> {
    const { stdout } = await run("node", ["scripts/db-migrate.mjs", "--bootstrap"], {
      cwd: CRM,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "production",
        DATABASE_URL: freshUrl,
        SEED_ORG_NAME: "Meridian Events",
        SEED_OWNER_EMAIL: process.env.SEED_OWNER_EMAIL!,
        APP_ORIGIN: "https://crm.meridian.test/",
        ...extra,
      },
    });
    return stdout;
  }

  const linkIn = (out: string) => /https:\/\/crm\.meridian\.test\/setup\/([A-Za-z0-9_-]+)/.exec(out)?.[1] ?? null;
  const LONG = "correct horse battery staple";

  async function onSuiteServer(...statements: string[]): Promise<void> {
    const admin = postgres(suiteUrl, { max: 1, onnotice: () => {} });
    try {
      for (const statement of statements) await admin.unsafe(statement);
    } finally {
      await admin.end({ timeout: 5 });
    }
  }

  beforeAll(async () => {
    ({ sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    onboarding = await import("@/modules/auth/onboarding");
    auth = await import("@/modules/auth/service");
    members = await import("@/modules/auth/members");
    await onSuiteServer(`DROP DATABASE IF EXISTS "${freshName}" WITH (FORCE)`, `CREATE DATABASE "${freshName}"`);
    freshSql = postgres(freshUrl, { max: 2, onnotice: () => {} });
    fresh = drizzle(freshSql, { schema }) as unknown as typeof fresh;
  }, 180_000);

  afterAll(async () => {
    await freshSql?.end({ timeout: 5 });
    await onSuiteServer(`DROP DATABASE IF EXISTS "${freshName}" WITH (FORCE)`);
    await sql.end({ timeout: 5 });
  }, 60_000);

  it("prints a one-time setup link on the first start, stores only its hash, and voids it on the next", { timeout: 180_000 }, async () => {
    const out = await firstStart();
    expect(out).toContain("+ organisation Meridian Events");
    expect(out).toContain("First owner: open this link to make owner@meridian.test this instance's admin with a password");
    const first = linkIn(out)!;
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rows = await fresh.select().from(schema.setupTokens);
    expect(rows).toHaveLength(1);
    // Stored as its SHA-256, never raw.
    const { sha256Hex } = await import("@/common/crypto");
    expect(rows[0]!.tokenHash).toBe(sha256Hex(first));
    expect(JSON.stringify(rows)).not.toContain(first);
    const ttl = rows[0]!.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(23.9 * 3_600_000);
    expect(ttl).toBeLessThanOrEqual(24 * 3_600_000);
    expect(await onboarding.setupLinkOwner(fresh, first)).toBe("owner@meridian.test");

    // A second start while nobody is an admin: a fresh link, and the first is dead.
    const second = linkIn(await firstStart())!;
    expect(second).not.toBe(first);
    expect(await fresh.select().from(schema.setupTokens)).toHaveLength(1);
    expect(await onboarding.setupLinkOwner(fresh, first)).toBeNull();
    expect(await onboarding.completeSetup(fresh, first, { name: "Ada", password: LONG })).toEqual({ ok: false });
    expect(await fresh.select().from(schema.users)).toEqual([]);
  });

  it("prints no link where somebody else lets the owner in, or Admin owns the people", { timeout: 120_000 }, async () => {
    const before = await fresh.select().from(schema.setupTokens);
    for (const extra of <Record<string, string>[]>[
      { GOOGLE_CLIENT_ID: "client.apps.googleusercontent.com" },
      { ENTRA_CLIENT_ID: "entra-client" },
      { CODEFOX_AUTH_ISSUER: "https://admin.meridian.test" },
      { PEOPLE_MANAGED_BY: "admin" },
      { SEED_OWNER_EMAIL: "" },
    ]) {
      const out = await firstStart(extra);
      expect(linkIn(out), JSON.stringify(extra)).toBeNull();
      expect(out).not.toContain("setup link");
    }
    // Nothing issued, nothing voided.
    expect(await fresh.select().from(schema.setupTokens)).toEqual(before);
  });

  it("refuses an expired link and a wrong one, and never says which", async () => {
    const { hashSetupToken } = await import("../../scripts/setup-link.mjs");
    const expired = "e".repeat(43);
    await fresh.insert(schema.setupTokens).values({ tokenHash: hashSetupToken(expired), expiresAt: new Date(Date.now() - 1000) });
    for (const token of [expired, "w".repeat(43), "../../etc", ""]) {
      expect(await onboarding.setupLinkOwner(fresh, token)).toBeNull();
      expect(await onboarding.completeSetup(fresh, token, { name: "Ada", password: LONG })).toEqual({ ok: false });
    }
    await fresh.delete(schema.setupTokens).where(eq(schema.setupTokens.tokenHash, hashSetupToken(expired)));
    expect(await fresh.select().from(schema.users)).toEqual([]);
  });

  let ownerId = "";

  it("makes the owner the manager with a password, signed in, once, and the link is gone", { timeout: 120_000 }, async () => {
    const token = linkIn(await firstStart())!;
    // The policy's own floor, before anything is written.
    await expect(onboarding.completeSetup(fresh, token, { name: "Ada", password: "short" })).rejects.toThrow("at least 12");
    expect(await onboarding.completeSetup(fresh, token, { name: "  ", password: LONG })).toEqual({ ok: false });

    const done = await onboarding.completeSetup(fresh, token, { name: " Ada  Lovelace ", password: LONG }, { ip: "203.0.113.9" });
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    ownerId = done.user.id;
    expect(done.user).toEqual({ id: ownerId, email: "owner@meridian.test", name: "Ada Lovelace", role: "admin" });
    expect((await auth.validateSession(fresh, done.token))?.role).toBe("admin");
    // The audit line every first admin gets, naming the door.
    const audit = await fresh.select().from(schema.auditEvents).where(eq(schema.auditEvents.entityId, ownerId));
    expect(audit.map((a) => [a.action, a.actorUserId, a.after])).toEqual([
      ["user.provisioned", ownerId, { email: "owner@meridian.test", role: "admin", via: "setup_link", invited: false, firstOwner: true }],
    ]);

    // The link is gone, and a second use is refused.
    expect(await fresh.select().from(schema.setupTokens)).toEqual([]);
    expect(await onboarding.setupLinkOwner(fresh, token)).toBeNull();
    expect(await onboarding.completeSetup(fresh, token, { name: "Eve", password: LONG })).toEqual({ ok: false });
    expect((await fresh.select().from(schema.users)).map((u) => u.email)).toEqual(["owner@meridian.test"]);

    // The password form takes the owner from now on.
    expect((await auth.loginWithPassword(fresh, "owner@meridian.test", LONG)).ok).toBe(true);
    // And with an admin, the first start issues nothing more.
    const out = await firstStart();
    expect(linkIn(out)).toBeNull();
    expect(await fresh.select().from(schema.setupTokens)).toEqual([]);
  });

  it("drops a link that outlived the first manager, the moment anybody tries it", async () => {
    const { hashSetupToken } = await import("../../scripts/setup-link.mjs");
    const stale = "s".repeat(43);
    await fresh.insert(schema.setupTokens).values({ tokenHash: hashSetupToken(stale), expiresAt: new Date(Date.now() + 3_600_000) });
    expect(await onboarding.setupLinkOwner(fresh, stale)).toBeNull();
    expect(await onboarding.completeSetup(fresh, stale, { name: "Eve", password: LONG })).toEqual({ ok: false });
    expect(await fresh.select().from(schema.setupTokens)).toEqual([]);
  });

  it("lets an invitee in with a password, as the invited role, once", async () => {
    const asAdmin = await members.inviteMember(fresh, ownerId, { email: "Grace@Meridian.test", role: "admin" });
    // Stored as the invite purpose's HMAC, never raw.
    const [stored] = await fresh.select().from(schema.userInvites).where(eq(schema.userInvites.id, asAdmin.id));
    expect(stored!.tokenHash).not.toContain(asAdmin.token);
    const { hashToken } = await import("@/common/crypto");
    expect(stored!.tokenHash).toBe(hashToken(asAdmin.token, "invite"));

    expect(await onboarding.inviteLinkEmail(fresh, asAdmin.token)).toBe("grace@meridian.test");
    const joined = await onboarding.acceptInviteWithPassword(fresh, asAdmin.token, { name: "Grace Hopper", password: LONG });
    expect(joined.ok).toBe(true);
    if (!joined.ok) return;
    expect(joined.user).toMatchObject({ email: "grace@meridian.test", name: "Grace Hopper", role: "admin" });
    expect((await auth.validateSession(fresh, joined.token))?.role).toBe("admin");
    const [audit] = await fresh.select().from(schema.auditEvents).where(eq(schema.auditEvents.entityId, joined.user.id));
    expect(audit!.after).toEqual({ email: "grace@meridian.test", role: "admin", via: "invite_link", invited: true });
    // Single use.
    expect(await onboarding.inviteLinkEmail(fresh, asAdmin.token)).toBeNull();
    expect(await onboarding.acceptInviteWithPassword(fresh, asAdmin.token, { name: "Mallory", password: LONG })).toEqual({ ok: false });
    expect((await auth.loginWithPassword(fresh, "grace@meridian.test", LONG)).ok).toBe(true);

    // A manager (a member who sees the team) keeps the flag the invitation carries.
    const lin = await members.inviteMember(fresh, ownerId, { email: "lin@meridian.test", role: "member", seesTeam: true });
    const member = await onboarding.acceptInviteWithPassword(fresh, lin.token, { name: "Lin", password: LONG });
    expect(member.ok && (await auth.validateSession(fresh, member.token))).toMatchObject({ role: "member", seesTeam: true });
  });

  it("refuses a revoked, expired, wrong or overtaken invitation", async () => {
    const revoked = await members.inviteMember(fresh, ownerId, { email: "rev@meridian.test", role: "member" });
    await members.revokeInvite(fresh, ownerId, revoked.id);
    const expired = await members.inviteMember(fresh, ownerId, { email: "old@meridian.test", role: "admin" });
    await fresh.update(schema.userInvites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.userInvites.id, expired.id));
    const overtaken = await members.inviteMember(fresh, ownerId, { email: "taken@meridian.test", role: "admin" });
    await fresh.insert(schema.users).values({ id: "usr_taken", email: "taken@meridian.test", name: "Taken", role: "member" });

    for (const token of [revoked.token, expired.token, overtaken.token, "w".repeat(43)]) {
      expect(await onboarding.acceptInviteWithPassword(fresh, token, { name: "X", password: LONG })).toEqual({ ok: false });
    }
    // The account that was there is untouched: no password planted, no promotion.
    const [taken] = await fresh.select().from(schema.users).where(eq(schema.users.id, "usr_taken"));
    expect([taken!.role, taken!.passwordHash]).toEqual(["member", null]);
    expect((await fresh.select().from(schema.users)).map((u) => u.email).sort()).toEqual([
      "grace@meridian.test", "lin@meridian.test", "owner@meridian.test", "taken@meridian.test",
    ]);
  });

  it("is in the deploy's migrate service, with the lock sign-in takes", async () => {
    const compose = readFileSync(`${CRM}/docker-compose.deploy.yml`, "utf8");
    for (const key of ["SEED_OWNER_EMAIL", "APP_ORIGIN", "PEOPLE_MANAGED_BY", "CODEFOX_AUTH_ISSUER", "GOOGLE_CLIENT_ID", "ENTRA_CLIENT_ID"]) {
      expect(compose).toContain(`${key}: \${${key}:-}`);
    }
    expect(compose).not.toMatch(/migrate:[\s\S]*?env_file[\s\S]*?\n {2}app:/);
    expect(readFileSync(`${CRM}/scripts/setup-link.mjs`, "utf8")).toContain(`pg_advisory_xact_lock(${members.MEMBERSHIP_LOCK_KEY})`);
  });
});

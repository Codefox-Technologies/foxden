import { randomBytes, randomUUID, scryptSync } from "node:crypto";
import type { AssertionClaims } from "@codefox/shared/assertions/types.ts";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "@/lib/db/client";
import type { StaffUser } from "@/lib/auth/types";
import {
  hasPasswordAccounts,
  createFirstManager,
  login,
  provisionCodefoxUser,
  provisionUser,
  resolveSession,
  revokeSession,
} from "@/lib/auth/service";
import { receiveMemberInvitation } from "@/lib/auth/invite";
import {
  deactivateTestUser,
  expireTestSessions,
  prepareTestDatabase,
  resetTestDatabase,
  TEST_DATABASE_URL,
} from "./helpers/database";
import { afterTransactionStatement } from "./helpers/transactions";
import { consumePasswordReset, createPasswordReset } from "@/lib/auth/reset";

describe("staff identity persistence", () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    await prepareTestDatabase();
    ({ db, close } = createDatabase(TEST_DATABASE_URL));
  });

  beforeEach(async () => resetTestDatabase());
  afterAll(async () => close?.());

  it("provisions, authenticates, resolves and revokes a session", async () => {
    const user = await provisionUser(db, { email: "operator@example.test", name: "Operator", password: "a-long-test-password", role: "admin" });
    const session = await login(db, { email: user.email, password: "a-long-test-password" });
    const rows = await db.execute(sql`select token_digest, expires_at from staff_sessions where user_id = ${user.id}`);
    expect(rows[0]?.token_digest).not.toContain(session.token);
    expect(new Date(String(rows[0]?.expires_at)).getTime() - Date.now()).toBeGreaterThan(7.9 * 60 * 60 * 1000);
    expect((await resolveSession(db, session.token))?.id).toBe(user.id);
    await revokeSession(db, session.token);
    expect(await resolveSession(db, session.token)).toBeNull();
  });

  it("rejects wrong passwords with the same generic error as unknown users", async () => {
    await provisionUser(db, { email: "operator@example.test", name: "Operator", password: "a-long-test-password", role: "admin" });
    await expect(login(db, { email: "operator@example.test", password: "wrong-password-value" }))
      .rejects.toMatchObject({ code: "auth.invalid_credentials", status: 401 });
    await expect(login(db, { email: "missing@example.test", password: "wrong-password-value" }))
      .rejects.toMatchObject({ code: "auth.invalid_credentials", status: 401 });
  });

  it("rejects a deactivated user and invalidates their existing sessions", async () => {
    const user = await provisionUser(db, { email: "operator@example.test", name: "Operator", password: "a-long-test-password", role: "member" });
    const session = await login(db, { email: user.email, password: "a-long-test-password" });
    await deactivateTestUser(db, user.id);

    await expect(login(db, { email: user.email, password: "a-long-test-password" }))
      .rejects.toMatchObject({ code: "auth.invalid_credentials", status: 401 });
    expect(await resolveSession(db, session.token)).toBeNull();
  });

  it("does not resolve expired sessions", async () => {
    const user = await provisionUser(db, { email: "operator@example.test", name: "Operator", password: "a-long-test-password", role: "admin" });
    const session = await login(db, { email: user.email, password: "a-long-test-password" });
    await expireTestSessions(db, user.id);
    expect(await resolveSession(db, session.token)).toBeNull();
  });

  it("does not silently change an account when provisioning is repeated", async () => {
    const input = { email: "Operator@Example.Test", name: "Operator", password: "a-long-test-password", role: "admin" as const };
    const first = await provisionUser(db, input);
    await expect(provisionUser(db, input)).resolves.toEqual(first);
    await expect(provisionUser(db, { ...input, name: "Different operator" })).rejects.toMatchObject({ code: "auth.user_exists", status: 409 });
    await expect(provisionUser(db, { ...input, role: "member" })).rejects.toMatchObject({ code: "auth.user_exists", status: 409 });
    await expect(provisionUser(db, { ...input, password: "another-long-password" })).rejects.toMatchObject({ code: "auth.user_exists", status: 409 });
  });

  it("allows both successful logins when the second waits on the throttle row lock", async () => {
    const input = { email: "operator@example.test", password: "a-long-test-password" };
    const user = await provisionUser(db, { ...input, name: "Operator", role: "admin" });
    await expect(login(db, { ...input, password: "wrong-password-value" })).rejects.toMatchObject({ status: 401 });
    let releaseLock!: () => void;
    let reportLocked!: () => void;
    const release = new Promise<void>((resolve) => { releaseLock = resolve; });
    const locked = new Promise<void>((resolve) => { reportLocked = resolve; });
    const firstDb = afterTransactionStatement(db, async (statement) => {
      if (statement.includes("from login_throttles") && statement.includes("for update")) {
        reportLocked();
        await release;
      }
    });
    const first = login(firstDb, input);
    await locked;
    const second = login(db, input);
    const results = Promise.allSettled([first, second]);
    try {
      const deadline = Date.now() + 5_000;
      let blocked = false;
      while (Date.now() < deadline) {
        const rows = await db.execute(sql`
          select exists (
            select 1 from pg_stat_activity where datname = current_database()
              and pid <> pg_backend_pid() and state = 'active' and wait_event_type = 'Lock'
              and query ilike '%from login_throttles%for update%'
          ) as blocked
        `);
        if (rows[0]?.blocked === true) { blocked = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked, "second login reached the actual PostgreSQL row-lock wait").toBe(true);
    } finally {
      releaseLock();
      await results;
    }
    const outcomes = await results;
    expect(outcomes.map((outcome) => outcome.status)).toEqual(["fulfilled", "fulfilled"]);
    for (const outcome of outcomes) {
      if (outcome.status === "fulfilled") expect(await resolveSession(db, outcome.value.token)).toMatchObject({ id: user.id });
    }
    expect(await db.execute(sql`select id from staff_sessions where user_id = ${user.id}`)).toHaveLength(2);
    expect((await db.execute(sql`select failed_attempts from login_throttles where normalized_email = ${input.email}`))[0]?.failed_attempts).toBe(0);
  });

  it("durably throttles a normalized email after five failed attempts in 15 minutes", async () => {
    await provisionUser(db, { email: "operator@example.test", name: "Operator", password: "a-long-test-password", role: "admin" });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(login(db, { email: attempt % 2 ? " OPERATOR@example.test " : "operator@example.test", password: randomBytes(12).toString("hex") }))
        .rejects.toMatchObject({ code: "auth.invalid_credentials", status: 401 });
    }
    await expect(login(db, { email: "operator@example.test", password: "a-long-test-password" }))
      .rejects.toMatchObject({ code: "auth.too_many_attempts", status: 429 });
  });

  it("signs a legacy scrypt hash in and re-writes it as argon2id", async () => {
    const user = await provisionUser(db, { email: "operator@example.test", name: "Operator", password: "a-long-test-password", role: "admin" });
    const salt = randomBytes(16);
    const digest = scryptSync("a-long-test-password", salt, 32, { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const legacy = ["scrypt", 16_384, 8, 1, salt.toString("base64url"), digest.toString("base64url")].join("$");
    await db.execute(sql`update users set password_hash = ${legacy} where id = ${user.id}`);

    const session = await login(db, { email: user.email, password: "a-long-test-password" });
    expect((await resolveSession(db, session.token))?.id).toBe(user.id);
    const [row] = await db.execute(sql`select password_hash from users where id = ${user.id}`);
    expect(String(row?.password_hash)).toMatch(/^\$argon2id\$/);
    await expect(login(db, { email: user.email, password: "a-long-test-password" })).resolves.toMatchObject({ user: { id: user.id } });
  });

  it("hashes new passwords with argon2id and refuses one outside 12..256", async () => {
    const user = await provisionUser(db, { email: "operator@example.test", name: "Operator", password: "a-long-test-password", role: "admin" });
    const [row] = await db.execute(sql`select password_hash from users where id = ${user.id}`);
    expect(String(row?.password_hash)).toMatch(/^\$argon2id\$/);
    await expect(provisionUser(db, { email: "short@example.test", name: "Short", password: "too-short", role: "member" }))
      .rejects.toMatchObject({ code: "auth.invalid_password", status: 400 });
  });

  describe("Codefox sign-in provisioning", () => {
    const claims = (over: Partial<AssertionClaims>): AssertionClaims => ({
      iss: "https://admin.example.test", aud: "communications", sub: "identity-1", jti: randomUUID(), iat: 0, exp: 0,
      email: "person@example.test", name: "Person", orgId: "org-1", app_user_id: null, app_role: "member", grants: [],
      ...over,
    } as AssertionClaims);

    it("creates an active member with no password, who cannot then sign in with one", async () => {
      const user = await provisionCodefoxUser(db, claims({ email: " Person@Example.Test " })) as StaffUser | null;
      expect(user).toMatchObject({ email: "person@example.test", name: "Person", role: "member", status: "active" });
      const [row] = await db.execute(sql`select password_hash from users where id = ${user!.id}`);
      expect(row?.password_hash).toBeNull();
      await expect(login(db, { email: "person@example.test", password: "a-long-test-password" }))
        .rejects.toMatchObject({ code: "auth.invalid_credentials", status: 401 });
      await expect(provisionCodefoxUser(db, claims({}))).resolves.toMatchObject({ id: user!.id });
    });

    describe("the inbox a new person starts with", () => {
      const inboxesOf = async (id: string) => (await db.execute(sql`select i.slug from inbox_grants g join inboxes i on i.id = g.inbox_id where g.user_id = ${id}`)).map((r) => String(r.slug));
      const addInbox = (retired = false) => db.execute(sql`insert into inboxes (id, name, slug, retired_at) values (${randomUUID()}, 'Sales', 'sales', ${retired ? sql`now()` : null})`);
      const arrives = async (over: Partial<AssertionClaims> = {}) => (await provisionCodefoxUser(db, claims(over)) as StaffUser).id;

      it("is the only one there is, from Admin or added here, and the log says why", async () => {
        await addInbox(true); // closed: not a second one to choose between
        const id = await arrives();
        expect(await inboxesOf(id)).toEqual(["general"]);
        const added = await provisionUser(db, { email: "added@example.test", name: "Added", password: "a-long-test-password", role: "member" });
        expect(await inboxesOf(added.id)).toEqual(["general"]);
        const log = await db.execute(sql`select actor_user_id, details from audit_events where action = 'inbox_access_granted' and details->>'targetId' = ${id}`);
        expect(log).toMatchObject([{ actor_user_id: null, details: { targetId: id, source: "only-inbox" } }]);
      });

      it("is left to a manager once there are two", async () => {
        await addInbox();
        expect(await inboxesOf(await arrives())).toEqual([]);
      });

      it("is not given back to somebody it was taken from, nor to anybody already here", async () => {
        const id = await arrives();
        await db.execute(sql`delete from inbox_grants where user_id = ${id}`);
        await arrives();
        await arrives({ app_user_id: id });
        expect(await inboxesOf(id)).toEqual([]);
      });

      it("is no row for a manager, who sees every inbox, nor for an agent", async () => {
        const manager = await provisionUser(db, { email: "manager@example.test", name: "Manager", password: "a-long-test-password", role: "admin" });
        const { externalUserId } = await receiveMemberInvitation(db, { email: "robot@example.test", role: "member", kind: "agent" });
        expect([await inboxesOf(manager.id), await inboxesOf(externalUserId!)]).toEqual([[], []]);
      });
    });

    it("counts as a password account only an active person who holds one, never someone Admin added", async () => {
      await provisionCodefoxUser(db, claims({}));
      expect(await hasPasswordAccounts(db)).toBe(false);
      const owner = await provisionUser(db, { email: "owner@example.test", name: "Owner", password: "a-long-test-password", role: "admin" });
      expect(await hasPasswordAccounts(db)).toBe(true);
      await deactivateTestUser(db, owner.id);
      expect(await hasPasswordAccounts(db)).toBe(false);
    });

    it("matches app_user_id before email, then email, and refuses a switched-off account", async () => {
      const linked = await provisionUser(db, { email: "linked@example.test", name: "Linked", password: "a-long-test-password", role: "admin" });
      const byEmail = await provisionUser(db, { email: "person@example.test", name: "Person", password: "a-long-test-password", role: "member" });
      await expect(provisionCodefoxUser(db, claims({ app_user_id: linked.id }))).resolves.toMatchObject({ id: linked.id, role: "admin" });
      await expect(provisionCodefoxUser(db, claims({ app_user_id: "not-a-uuid" }))).resolves.toMatchObject({ id: byEmail.id });
      await deactivateTestUser(db, byEmail.id);
      await expect(provisionCodefoxUser(db, claims({}))).resolves.toBeNull();
    });
  });

  it("resets a forgotten password with an emailed link: once, ending every session, and never for an account with no password", async () => {
    const user = await provisionUser(db, { email: "operator@example.test", name: "Operator", password: "a-long-test-password", role: "admin" });
    const old = await login(db, { email: user.email, password: "a-long-test-password" });
    expect(await createPasswordReset(db, "nobody@example.test")).toBeNull();
    const sso = await provisionCodefoxUser(db, { iss: "https://admin.example.test", aud: "communications", sub: "idn_sso", exp: 0, iat: 0, jti: "j1", email: "sso@example.test", name: "Sso", orgId: "org", app_user_id: null, app_role: "member", grants: [] } as AssertionClaims);
    expect(sso).toBeTruthy();
    expect(await createPasswordReset(db, "sso@example.test")).toBeNull();

    const token = (await createPasswordReset(db, " Operator@Example.test "))!;
    expect(token).toBeTruthy();
    // A password the policy refuses does not burn the link.
    await expect(consumePasswordReset(db, token, "short")).rejects.toMatchObject({ code: "auth.weak_password", status: 400 });
    await consumePasswordReset(db, token, "a-brand-new-password");
    expect(await resolveSession(db, old.token)).toBeNull();
    await expect(login(db, { email: user.email, password: "a-brand-new-password" })).resolves.toMatchObject({ user: { id: user.id } });
    await expect(consumePasswordReset(db, token, "another-new-password")).rejects.toMatchObject({ code: "auth.reset_link_invalid" });
  });

  it("makes the first manager from the setup link once, and only one when two first boots race", async () => {
    const both = await Promise.all([
      createFirstManager(db, { email: "first@example.test", name: "First", password: "a-long-test-password" }),
      createFirstManager(db, { email: "second@example.test", name: "Second", password: "a-long-test-password" }),
    ]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(both.find(Boolean)).toMatchObject({ role: "admin", status: "active" });
    expect(await createFirstManager(db, { email: "third@example.test", name: "Third", password: "a-long-test-password" })).toBeNull();
    const made = both.find(Boolean)!;
    await expect(login(db, { email: made.email, password: "a-long-test-password" })).resolves.toMatchObject({ user: { id: made.id, role: "admin" } });
    await expect(createFirstManager(db, { email: "weak@example.test", name: "Weak", password: "short" })).rejects.toMatchObject({ code: "auth.invalid_password" });
  });
});

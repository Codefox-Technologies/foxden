import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssertionClaims } from "@codefox/shared/assertions/types.ts";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { memberInvitationResultSchema, MEMBER_INVITATION_PATH, signMemberInvitation } from "@codefox/shared/contracts/provision.ts";
import type { SuiteTokenVerifier } from "@codefox/shared/mcp/suite-token.ts";
import { createDatabase, type Database } from "@/lib/db/client";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL, TEST_OWNER_DATABASE_URL } from "./helpers/database";

/**
 * Agents in Culpeo (migration 0032): how one is made, and every door that must
 * stay shut to it. Real database, real signatures; only the environment is stubbed.
 */

const SECRET = "f".repeat(40);
const BASE_URL = "https://communications.example.test";
const URL_ = new URL(MEMBER_INVITATION_PATH, BASE_URL).toString();
const AGENT_EMAIL = "claude@agents.example.test";

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function invitation(over: Record<string, unknown> = {}) {
  return { v: 1 as const, app: "communications" as const, identityId: "idn_agent1", email: AGENT_EMAIL, name: "Claude", role: "member" as const, kind: "agent" as const, ...over };
}

function request(signed: { body: string; headers: Record<string, string> }): Request {
  return new Request(URL_, { method: "POST", body: signed.body, headers: signed.headers });
}

describe("agents in Culpeo", () => {
  let db: Database;
  let close: () => Promise<void>;
  let service: typeof import("@/lib/auth/service");
  let post: (request: Request) => Promise<Response>;

  beforeAll(async () => {
    process.env.APP_SECRET = "a-communications-test-secret-long-enough";
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.BASE_URL = BASE_URL;
    process.env.ORG_NAME = "Test team";
    await prepareTestDatabase();
    ({ db, close } = createDatabase(TEST_DATABASE_URL));
  });
  beforeEach(async () => {
    vi.resetModules();
    process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
    process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.test";
    delete process.env.STAFF_MANAGED_BY;
    await resetTestDatabase();
    service = await import("@/lib/auth/service");
    ({ POST: post } = await import("@/app/api/admin/members/route"));
  });
  afterAll(async () => {
    await close();
  });

  const rows = async (email = AGENT_EMAIL) => db.execute(sql`select id, role, kind, status, password_hash from users where email = ${email}`);
  const count = async () => Number((await db.execute(sql`select count(*)::int as n from users`))[0]!.n);

  it("404s when no feed secret is configured, so an open receiver can never exist", async () => {
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    vi.resetModules();
    const { POST } = await import("@/app/api/admin/members/route");
    const res = await POST(request(signMemberInvitation(invitation(), SECRET, nowSec())));
    expect(res.status).toBe(404);
    expect(await count()).toBe(0);
  });

  it("refuses a bad signature, writing nothing", async () => {
    const res = await post(request(signMemberInvitation(invitation(), "x".repeat(40), nowSec())));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "bad_signature" });
    expect(await count()).toBe(0);
  });

  it("refuses a stale request, writing nothing", async () => {
    const res = await post(request(signMemberInvitation(invitation(), SECRET, nowSec() - 3600)));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "stale_request" });
    expect(await count()).toBe(0);
  });

  it("refuses an invitation signed for another app, and one whose body names another app", async () => {
    const forPulse = await post(request(signMemberInvitation(invitation({ app: "pulse", role: "member" }), SECRET, nowSec())));
    expect(forPulse.status).toBe(401); // the signature binds the receiving app
    // Signed correctly for Culpeo over a body that claims another app: the body is not trusted for routing.
    const raw = JSON.stringify(invitation({ app: "pulse" }));
    const ts = String(nowSec());
    const res = await post(request({
      body: raw,
      headers: {
        "content-type": "application/json",
        "x-codefox-timestamp": ts,
        "x-codefox-signature": signBody(signedGatewayPayload(ts, "communications", MEMBER_INVITATION_PATH, raw), SECRET),
      },
    }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "wrong_app" });
    expect(await count()).toBe(0);
  });

  it("a person invitation writes no row: people are made at their first sign-in", async () => {
    const res = await post(request(signMemberInvitation(invitation({ kind: "person", email: "ada@example.test" }), SECRET, nowSec())));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "invited", externalUserId: null });
    expect(await count()).toBe(0);
  });

  it("an agent invitation creates a member-level, passwordless, active agent, even when admin was asked for, and is idempotent", async () => {
    const res = await post(request(signMemberInvitation(invitation({ role: "admin" }), SECRET, nowSec())));
    expect(res.status).toBe(200);
    const answer = memberInvitationResultSchema.parse(await res.json()); // a uuid passes codeShapedId(200)
    expect(answer.status).toBe("created");
    expect(answer.externalUserId).toMatch(/^[0-9a-f-]{36}$/);
    const [row] = await rows();
    expect(row).toMatchObject({ id: answer.externalUserId, role: "member", kind: "agent", status: "active", password_hash: null });
    const [audit] = await db.execute(sql`select actor_user_id, action, details from audit_events where action = 'staff_agent_provisioned'`);
    expect(audit).toMatchObject({ actor_user_id: null, details: { source: "codefox-admin", requestedRole: "admin", clamped: true } });

    const again = memberInvitationResultSchema.parse(await (await post(request(signMemberInvitation(invitation(), SECRET, nowSec())))).json());
    expect(again).toEqual({ status: "exists", externalUserId: answer.externalUserId, deactivated: false });
    expect(await count()).toBe(1);
  });

  it("an address held by a person is a conflict: nothing is created or linked", async () => {
    const person = await service.provisionUser(db, { email: AGENT_EMAIL, name: "Pat", password: "correct horse battery", role: "admin" });
    const res = await post(request(signMemberInvitation(invitation({ email: "Claude@Agents.Example.Test" }), SECRET, nowSec())));
    expect(await res.json()).toEqual({ status: "conflict", externalUserId: null });
    expect(await count()).toBe(1);
    expect((await rows())[0]).toMatchObject({ id: person.id, kind: "person", role: "admin" });
  });

  it("concurrent agent invitations make exactly one row and agree on its id", async () => {
    const send = () => post(request(signMemberInvitation(invitation(), SECRET, nowSec()))).then((r) => r.json() as Promise<{ status: string; externalUserId: string }>);
    const answers = await Promise.all([send(), send(), send()]);
    expect(await count()).toBe(1);
    expect(new Set(answers.map((a) => a.externalUserId)).size).toBe(1);
    expect(answers.filter((a) => a.status === "created")).toHaveLength(1);
  });

  async function makeAgent(): Promise<string> {
    const answer = (await (await post(request(signMemberInvitation(invitation(), SECRET, nowSec())))).json()) as { externalUserId: string };
    return answer.externalUserId;
  }

  it("password login for an agent is refused with agent_cannot_sign_in, even with a hash planted by hand", async () => {
    await makeAgent();
    await expect(service.login(db, { email: AGENT_EMAIL, password: "anything at all 123" })).rejects.toMatchObject({ code: "agent_cannot_sign_in", status: 403 });
    await service.provisionUser(db, { email: "boss@example.test", name: "Boss", password: "correct horse battery", role: "admin" });
    const [boss] = await db.execute(sql`select password_hash from users where email = 'boss@example.test'`);
    await db.execute(sql`update users set password_hash = ${boss!.password_hash as string} where email = ${AGENT_EMAIL}`);
    await expect(service.login(db, { email: AGENT_EMAIL, password: "correct horse battery" })).rejects.toMatchObject({ code: "agent_cannot_sign_in" });
    expect(Number((await db.execute(sql`select count(*)::int as n from staff_sessions`))[0]!.n)).toBe(0);
  });

  it("the account-creation door cannot turn an agent's address into a password account", async () => {
    await makeAgent();
    await expect(service.provisionUser(db, { email: AGENT_EMAIL, name: "Claude", password: "correct horse battery", role: "member" }))
      .rejects.toMatchObject({ code: "agent_cannot_sign_in" });
    expect((await rows())[0]).toMatchObject({ kind: "agent", password_hash: null });
  });

  it("Sign in with Codefox is refused for an agent, by id and by address, and creates nothing", async () => {
    const id = await makeAgent();
    const claims = (over: Partial<AssertionClaims>) => ({ email: AGENT_EMAIL, name: "Claude", app_role: "member", app_user_id: null, ...over }) as unknown as AssertionClaims;
    expect(await service.provisionCodefoxUser(db, claims({ app_user_id: id }))).toEqual({ refuse: "agent_cannot_sign_in" });
    expect(await service.provisionCodefoxUser(db, claims({}))).toEqual({ refuse: "agent_cannot_sign_in" });
    expect(await count()).toBe(1);
  });

  it("a session row for an agent does not resolve", async () => {
    const id = await makeAgent();
    const { token } = await service.createSession(db, id);
    expect(await service.resolveSession(db, token)).toBeNull();
  });

  it("promoting an agent to admin is refused, by the service, the CLI door and the database", async () => {
    const id = await makeAgent();
    const admin = await service.provisionUser(db, { email: "boss@example.test", name: "Boss", password: "correct horse battery", role: "admin" });
    await expect(service.setUserRole(db, admin, id, "admin")).rejects.toMatchObject({ code: "auth.agent_admin" });
    await expect(service.setUserRoleByEmail(db, { email: AGENT_EMAIL, role: "admin" })).rejects.toThrow(/cannot be given Can manage/);
    await expect(db.execute(sql`update users set role = 'admin' where id = ${id}`)).rejects.toThrow();
    expect((await rows())[0]).toMatchObject({ role: "member", kind: "agent" });
  });

  it("an agent is not counted as an administrator, so it cannot be what lets the last person step down", async () => {
    // Older data could hold an admin agent only by bypassing 0032's CHECK; drop it to prove the code does not lean on it.
    // DDL goes through the owner: under communications_app the suite's own login may not alter a table.
    const owner = createDatabase(TEST_OWNER_DATABASE_URL);
    await owner.db.execute(sql`alter table users drop constraint users_agent_member_check`);
    try {
      const id = await makeAgent();
      await db.execute(sql`update users set role = 'admin' where id = ${id}`);
      const only = await service.provisionUser(db, { email: "boss@example.test", name: "Boss", password: "correct horse battery", role: "admin" });
      await expect(service.setUserRole(db, only, only.id, "member")).rejects.toMatchObject({ code: "auth.last_admin" });
      await expect(service.setUserStatus(db, only, only.id, false)).rejects.toMatchObject({ code: "auth.last_admin" });
    } finally {
      await db.execute(sql`update users set role = 'member' where kind = 'agent'`);
      await owner.db.execute(sql`alter table users add constraint users_agent_member_check check (kind <> 'agent' or role = 'member')`);
      await owner.close();
    }
  });

  it("the people-master fold never touches an agent's role", async () => {
    process.env.STAFF_MANAGED_BY = "admin";
    process.env.CODEFOX_AUTH_ISSUER = "https://admin.example.test";
    vi.resetModules();
    const fresh = await import("@/lib/auth/service");
    try {
      const id = await makeAgent();
      const result = await fresh.syncStaffRolesFromAdmin(db, async () => new Map([[id, { role: "admin", grantedAt: new Date().toISOString() }]]));
      expect(result.changed).toBe(0);
      expect((await rows())[0]).toMatchObject({ role: "member" });
    } finally {
      delete process.env.CODEFOX_AUTH_ISSUER;
    }
  });

  it("a suite token for an agent resolves only through app_user_id; a token carrying only its email is refused", async () => {
    const id = await makeAgent();
    const { resolveSuiteActor } = await import("@/lib/mcp/suite-auth");
    const verifying = (claims: Record<string, unknown>) =>
      (async () => ({ ok: true, claims: { iat: 1, ...claims } })) as unknown as SuiteTokenVerifier;
    const actor = await resolveSuiteActor(db, "jws", verifying({ app_user_id: id }));
    expect(actor).toMatchObject({ id, email: AGENT_EMAIL, role: "member", status: "active", keyId: "foxden_gateway" });
    expect(await resolveSuiteActor(db, "jws", verifying({ email: AGENT_EMAIL }))).toBeNull();
    expect(await resolveSuiteActor(db, "jws", verifying({ app_user_id: randomUUID() }))).toBeNull();
    // Switched off, it stops resolving at once.
    await db.execute(sql`update users set status = 'deactivated' where id = ${id}`);
    expect(await resolveSuiteActor(db, "jws", verifying({ app_user_id: id }))).toBeNull();
  });

  it("through the gateway an agent holds exactly its member role: managers only services refuse it", async () => {
    const id = await makeAgent();
    const { resolveSuiteActor } = await import("@/lib/mcp/suite-auth");
    const verifying = (async () => ({ ok: true, claims: { iat: 1, app_user_id: id } })) as unknown as SuiteTokenVerifier;
    const actor = (await resolveSuiteActor(db, "jws", verifying))!;
    await expect(service.listStaff(db, actor)).rejects.toMatchObject({ status: 403 });
    await expect(service.setUserRole(db, actor, id, "admin")).rejects.toMatchObject({ status: 403 });
  });
});

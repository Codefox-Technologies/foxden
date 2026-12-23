import { beforeEach, describe, expect, it } from "vitest";
import type { MemberInvitation } from "@codefox/shared/contracts/provision.ts";
import { memberInvite } from "@codefox/shared/suite/admin-messages.ts";
import { adminAsks } from "@codefox/shared/testing/suite-door.ts";

process.env.CODEFOX_AUTH_ORIGIN = "https://admin.suite.test";
const SECRET = "f".repeat(40);
process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
process.env.SEED_OWNER_EMAIL = "owner@pampas.test";

const { eq } = await import("drizzle-orm");
const admin = adminAsks((await import("@/app/api/suite/call/route")).POST, "pampas", SECRET);
const { db } = await import("@/lib/db/client");
const { users, auditEvents } = await import("@/lib/db/schema");
const { resetDb } = await import("@/lib/test/db");
const { needsSetup, bootstrapAdmin } = await import("./bootstrap");
const { findOrCreateSsoUser } = await import("./sso");
const { setRoleFromAdmin } = await import("@/lib/access/people-from-admin");
const { AGENT_CANNOT_SIGN_IN } = await import("./members");

const IDENTITY = "idn_agent_1";

const send = (body: Partial<MemberInvitation> = {}, secret?: string) =>
  admin(memberInvite, { v: 1, app: "pampas", identityId: IDENTITY, email: "fox@agents.pampas.test", name: "Fox", role: "member", kind: "agent", ...body }, secret);

const rows = () => db.select().from(users);

beforeEach(async () => {
  await resetDb();
});

describe("Admin's invitation", () => {
  it("makes an agent: a passwordless member of kind agent, answered created, audited", async () => {
    const res = await send();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; externalUserId: string };
    expect(body.status).toBe("created");
    const [agent] = await db.select().from(users).where(eq(users.id, body.externalUserId));
    expect(agent).toMatchObject({ email: "fox@agents.pampas.test", name: "Fox", role: "member", kind: "agent", passwordHash: null });
    const audit = await db.select().from(auditEvents);
    expect(audit.map((a) => a.action)).toContain("user.agent_provisioned");
  });

  it("is idempotent: a second invitation reports the same agent", async () => {
    const first = (await (await send()).json()) as { externalUserId: string };
    const second = (await (await send({ email: "FOX@agents.pampas.test" })).json()) as { status: string; externalUserId: string };
    expect(second).toEqual({ status: "exists", externalUserId: first.externalUserId });
    expect(await rows()).toHaveLength(1);
  });

  it("makes a member even when Admin names admin: a manager agent would reach Settings", async () => {
    const res = (await (await send({ role: "admin" })).json()) as { externalUserId: string };
    const [agent] = await db.select().from(users).where(eq(users.id, res.externalUserId));
    expect(agent!.role).toBe("member");
  });

  it("answers a person's address with a conflict and no user id, and touches nothing", async () => {
    await db.insert(users).values({ id: "usr_ada", email: "Fox@Agents.Pampas.test", name: "Ada", role: "admin" });
    const body = (await (await send()).json()) as { status: string; externalUserId: string | null };
    expect(body).toEqual({ status: "conflict", externalUserId: null });
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: "usr_ada", kind: "person", role: "admin" });
  });

  it("writes nothing for a person: Pampas makes people at first sign-in", async () => {
    const body = (await (await send({ kind: "person", email: "ada@pampas.test" })).json()) as { status: string };
    expect(body.status).toBe("invited");
    expect(await rows()).toHaveLength(0);
  });

  it("refuses a forged signature and an invitation to another app", async () => {
    expect((await send({}, "x".repeat(40))).status).toBe(401);
    expect((await send({ app: "corsac" })).status).toBe(403);
    expect(await rows()).toHaveLength(0);
  });
});

describe("what an agent can never do in Pampas", () => {
  async function makeAgent() {
    return ((await (await send()).json()) as { externalUserId: string }).externalUserId;
  }

  it("is never made a manager, by a role change from Admin", async () => {
    const id = await makeAgent();
    await db.insert(users).values({ id: "usr_boss", email: "boss@pampas.test", name: "Boss", role: "admin" });
    await expect(setRoleFromAdmin(db, id, "admin")).rejects.toMatchObject({ reason: "agent-admin" });
    const [agent] = await db.select().from(users).where(eq(users.id, id));
    expect(agent!.role).toBe("member");
  });

  it("never signs in: a Google or Codefox leg at its address is refused and nothing is changed", async () => {
    await makeAgent();
    await db.insert(users).values({ id: "usr_boss", email: "boss@pampas.test", name: "Boss", role: "admin" });
    expect(await findOrCreateSsoUser(db, { email: "Fox@Agents.Pampas.test", name: "Whoever" })).toEqual({
      refuse: AGENT_CANNOT_SIGN_IN,
    });
    expect(await rows()).toHaveLength(2);
  });

  it("keeps nobody Admin let in waiting for the owner, whose account is made for them to find", async () => {
    // Through Google nobody vouched for them, so they still wait.
    expect(await findOrCreateSsoUser(db, { email: "ruth@pampas.test", name: "Ruth" })).toEqual({ refuse: "setup_required" });
    expect(await rows()).toEqual([]);
    expect(await findOrCreateSsoUser(db, { email: "ruth@pampas.test", name: "Ruth", admitted: true })).toMatchObject({ email: "ruth@pampas.test", name: "Ruth", role: "member" });
    const [waiting] = await db.select().from(users).where(eq(users.email, "owner@pampas.test"));
    expect(waiting).toMatchObject({ role: "admin", name: "owner", passwordHash: null });
    expect(await findOrCreateSsoUser(db, { email: "owner@pampas.test", name: "Olive Hart", admitted: true })).toMatchObject({ id: waiting!.id, name: "Olive Hart", role: "admin" });
    expect(await rows()).toHaveLength(2);
  });

  it("does not close first boot: only a person does", async () => {
    await makeAgent();
    expect(await rows()).toHaveLength(1);
    expect(await needsSetup(db)).toBe(true);
    const admin = await bootstrapAdmin(db, { email: "owner@pampas.test", name: "Owner", password: "correct horse battery staple 42" });
    expect(admin.role).toBe("admin");
    expect(await needsSetup(db)).toBe(false);
  });
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MEMBER_INVITATION_PATH } from "@codefox/shared/contracts/provision.ts";
import { SIGNATURE_HEADER, signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { newId } from "@/common/ids";

/**
 * POST /api/admin/members through the real route, against a real Postgres.
 *
 * The secret is named before anything reads `env()`, which caches.
 */
const SECRET = "member-invitation-integration-secret-0123456789";
process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
process.env.CODEFOX_AUTH_ORIGIN = "https://admin.test.invalid";

function invite(
  body: Record<string, unknown>,
  opts: { secret?: string; nowSec?: number; signedFor?: string } = {},
): Request {
  const raw = JSON.stringify({ v: 1, app: "fennec", identityId: "idn_test", name: null, role: "member", ...body });
  const ts = String(Math.floor(opts.nowSec ?? Date.now() / 1000));
  const payload = signedGatewayPayload(ts, opts.signedFor ?? "fennec", MEMBER_INVITATION_PATH, raw);
  return new Request(`http://localhost${MEMBER_INVITATION_PATH}`, {
    method: "POST",
    body: raw,
    headers: {
      "content-type": "application/json",
      [TIMESTAMP_HEADER]: ts,
      [SIGNATURE_HEADER]: signBody(payload, opts.secret ?? SECRET),
    },
  });
}

describe("POST /api/admin/members", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let POST: typeof import("@/app/api/admin/members/route").POST;
  let members: typeof import("@/modules/auth/members");
  let auth: typeof import("@/modules/auth/service");

  const EXISTING = newId("usr");
  const LEFT = newId("usr");
  const made: string[] = [EXISTING, LEFT];
  const emails: string[] = [];
  const address = (tag: string) => {
    const email = `${tag}-${newId("x")}@test.local`.toLowerCase();
    emails.push(email);
    return email;
  };
  let existingEmail = "";
  let leftEmail = "";

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ POST } = await import("@/app/api/admin/members/route"));
    members = await import("@/modules/auth/members");
    auth = await import("@/modules/auth/service");
    existingEmail = address("existing");
    leftEmail = address("left");
    await db.insert(schema.users).values([
      { id: EXISTING, email: existingEmail, name: "Existing", role: "member" },
      { id: LEFT, email: leftEmail, name: "Left", role: "member", disabledAt: new Date() },
    ]);
  });

  afterAll(async () => {
    const { inArray } = await import("drizzle-orm");
    await db.delete(schema.userInvites).where(inArray(schema.userInvites.email, emails));
    await db.delete(schema.users).where(inArray(schema.users.id, made));
  });

  async function userRow(id: string) {
    const { eq } = await import("drizzle-orm");
    return (await db.select().from(schema.users).where(eq(schema.users.id, id)))[0]!;
  }

  async function liveInvites(email: string) {
    return (await members.listPendingInvites(db)).filter((i) => i.email === email);
  }

  it("refuses a bad signature", async () => {
    const res = await POST(invite({ email: address("sig") }, { secret: "x".repeat(40) }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "bad_signature" });
  });

  it("refuses a stale timestamp", async () => {
    const res = await POST(invite({ email: address("stale") }, { nowSec: Date.now() / 1000 - 3600 }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "stale_request" });
  });

  it("refuses an invitation addressed to another app", async () => {
    const res = await POST(invite({ app: "corsac", email: address("wrong") }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "wrong_app" });
  });

  it("reports an existing account and changes nothing", async () => {
    const before = await userRow(EXISTING);
    const res = await POST(invite({ email: existingEmail, role: "admin", name: "Renamed" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "exists", externalUserId: EXISTING, deactivated: false });
    expect(await userRow(EXISTING)).toEqual(before);
    expect(await liveInvites(existingEmail)).toHaveLength(0);
  });

  it("matches an existing account whatever the case of the address", async () => {
    const res = await POST(invite({ email: existingEmail.toUpperCase() }));
    expect(await res.json()).toMatchObject({ status: "exists", externalUserId: EXISTING });
  });

  it("reports a deactivated account and never switches it back on", async () => {
    const res = await POST(invite({ email: leftEmail, role: "admin" }));
    expect(await res.json()).toEqual({ status: "exists", externalUserId: LEFT, deactivated: true });
    const row = await userRow(LEFT);
    expect(row.disabledAt).not.toBeNull();
    expect(row.role).toBe("member");
  });

  it("invites a new address with the role, applied on first sign-in, and is idempotent", async () => {
    const email = address("new");
    const first = await POST(invite({ email, role: "admin" }));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ status: "invited", externalUserId: null });
    const again = await POST(invite({ email, role: "admin" }));
    expect(await again.json()).toEqual({ status: "invited", externalUserId: null });

    const live = await liveInvites(email);
    expect(live).toHaveLength(1);
    expect(live[0]!.role).toBe("admin");
    // No account is made until they sign in, so an invited admin never counts.
    expect((await members.listMembers(db)).some((m) => m.email === email)).toBe(false);

    const user = await auth.findOrCreateSsoUser(db, { email, name: "New" });
    made.push(user!.id);
    expect(user!.role).toBe("admin");
    expect(await liveInvites(email)).toHaveLength(0);
  });

  it("audits Admin's invitation with no Fennec actor", async () => {
    const { and, eq, sql } = await import("drizzle-orm");
    const email = address("audited");
    await POST(invite({ email }));
    const [row] = await db
      .select()
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.action, "user.invited"), sql`${schema.auditEvents.after}->>'email' = ${email}`));
    expect(row!.actorUserId).toBeNull();
    expect(row!.after).toMatchObject({ email, role: "member", via: "codefox-admin" });
  });
  it("still only invites a person, whether or not the body names the kind", async () => {
    for (const body of [{}, { kind: "person" }]) {
      const email = address("person");
      const res = await POST(invite({ email, name: "Ada", ...body }));
      expect(await res.json()).toEqual({ status: "invited", externalUserId: null });
      expect(await liveInvites(email)).toHaveLength(1);
      expect((await members.listMembers(db)).some((m) => m.email === email)).toBe(false);
    }
  });

  it("creates an agent's user directly: named, a member, no password, no invitation", async () => {
    const email = address("agent");
    const res = await POST(invite({ email, name: "Fox (agent)", kind: "agent" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ status: "created" });
    expect(body.externalUserId).toMatch(/^usr_/);
    made.push(body.externalUserId);

    const row = await userRow(body.externalUserId);
    expect(row).toMatchObject({ email, name: "Fox (agent)", role: "member", kind: "agent", passwordHash: null, disabledAt: null });
    expect(await liveInvites(email)).toHaveLength(0);

    const { and, eq } = await import("drizzle-orm");
    const [audit] = await db
      .select()
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.action, "user.provisioned"), eq(schema.auditEvents.entityId, body.externalUserId)));
    expect(audit!.actorUserId).toBeNull();
    expect(audit!.after).toEqual({ email, role: "member", kind: "agent", via: "codefox-admin" });

    // Sent again, the agent is reported, not duplicated.
    const again = await POST(invite({ email, name: "Fox (agent)", kind: "agent" }));
    expect(await again.json()).toEqual({ status: "exists", externalUserId: body.externalUserId, deactivated: false });
  });

  it("clamps an agent asked for as admin to member, and says so in the audit row", async () => {
    const email = address("agent-admin");
    const body = await (await POST(invite({ email, name: null, role: "admin", kind: "agent" }))).json();
    expect(body.status).toBe("created");
    made.push(body.externalUserId);
    const row = await userRow(body.externalUserId);
    expect(row.role).toBe("member");
    expect(row.name).toBe(members.DEFAULT_AGENT_NAME);

    const { and, eq } = await import("drizzle-orm");
    const [audit] = await db
      .select()
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.action, "user.provisioned"), eq(schema.auditEvents.entityId, body.externalUserId)));
    expect(audit!.after).toMatchObject({ role: "member", requestedRole: "admin", clamped: true });
  });

  it("refuses an agent invitation at a person's address: conflict, no id, nothing changed", async () => {
    // Answering `exists` here would have Admin link the agent to this person,
    // and the agent's key would then act as them, with their role.
    for (const [id, email] of [[EXISTING, existingEmail], [LEFT, leftEmail]] as const) {
      const before = await userRow(id);
      const res = await POST(invite({ email, kind: "agent", name: "Fox", role: "member" }));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: "conflict", externalUserId: null });
      expect(await userRow(id)).toEqual(before);
      expect(await liveInvites(email)).toHaveLength(0);
    }
    // Whatever the case of the address.
    expect(await (await POST(invite({ email: existingEmail.toUpperCase(), kind: "agent" }))).json()).toEqual({
      status: "conflict",
      externalUserId: null,
    });
  });

  it("refuses the race too: a person's row that lands before the agent's insert is a conflict", async () => {
    // The race loser in provisionAgent, reached directly: the existence check
    // has already passed, and a first sign-in made a person's row in between.
    const email = address("raced");
    const PERSON = newId("usr");
    made.push(PERSON);
    await db.insert(schema.users).values({ id: PERSON, email, name: "Raced Person", role: "admin" });
    const before = await userRow(PERSON);
    expect(await members.provisionAgent(db, { email, role: "member", name: "Fox" })).toEqual({
      status: "conflict",
      externalUserId: null,
    });
    expect(await userRow(PERSON)).toEqual(before);
    expect((await members.listMembers(db)).filter((m) => m.email === email)).toHaveLength(1);
  });

  it("still reports an agent that won the race as exists, with its id", async () => {
    const email = address("agent-raced");
    const first = await (await POST(invite({ email, kind: "agent", name: "Fox" }))).json();
    made.push(first.externalUserId);
    expect(await members.provisionAgent(db, { email, role: "member", name: "Fox" })).toEqual({
      status: "exists",
      externalUserId: first.externalUserId,
      deactivated: false,
    });
  });

  it("never signs anybody in as the agent through SSO", async () => {
    const email = address("agent-sso");
    const body = await (await POST(invite({ email, name: "Fox", kind: "agent" }))).json();
    made.push(body.externalUserId);
    expect(await auth.findOrCreateSsoUser(db, { email, name: "Somebody" })).toBeNull();
    expect(await auth.findOrCreateSsoUser(db, { email, name: "Somebody" }, "codefox_sso")).toBeNull();
    // And no second row was provisioned beside it.
    expect((await members.listMembers(db)).filter((m) => m.email === email)).toHaveLength(1);
  });
});

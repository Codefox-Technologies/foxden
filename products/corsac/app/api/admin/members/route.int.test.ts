import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { MEMBER_INVITATION_PATH } from "@codefox/shared/contracts/provision.ts";
import { SIGNATURE_HEADER, signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { findOrCreateSsoUser } from "@/lib/auth/sso";
import { db } from "@/lib/db/client";
import { adminEvents, userInvites, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

/**
 * Codefox Admin's member invitation, end to end: a real signature over a real
 * request, against the real database, then the first central sign-in that
 * claims it. The only thing stubbed is the environment.
 */

const SECRET = "i".repeat(40);
const TAG = newId("usr").toLowerCase();
const address = (name: string) => `${name}-${TAG}@invite.test`;
const EXISTING = newId("usr");
const LEFT = newId("usr");

function invite(body: Record<string, unknown>, opts: { secret?: string; nowSec?: number } = {}): Request {
  const raw = JSON.stringify({ v: 1, app: "corsac", identityId: "idn_test", name: null, role: "member", ...body });
  const ts = String(Math.floor(opts.nowSec ?? Date.now() / 1000));
  return new Request(`http://localhost:3000${MEMBER_INVITATION_PATH}`, {
    method: "POST",
    body: raw,
    headers: {
      "content-type": "application/json",
      [TIMESTAMP_HEADER]: ts,
      [SIGNATURE_HEADER]: signBody(signedGatewayPayload(ts, "corsac", MEMBER_INVITATION_PATH, raw), opts.secret ?? SECRET),
    },
  });
}

const load = async () => {
  vi.resetModules(); // env() and the feed's globalThis fold both cache
  return import("./route");
};

const liveInvites = (email: string) =>
  db
    .select()
    .from(userInvites)
    .where(sql`lower(${userInvites.email}) = ${email} and ${userInvites.usedAt} is null and ${userInvites.revokedAt} is null`);

const userRow = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0]!;

beforeAll(async () => {
  await db.insert(users).values([
    { id: EXISTING, email: address("Existing"), name: "Existing", role: "member" },
    { id: LEFT, email: address("left"), name: "Left", role: "member", deactivatedAt: new Date() },
  ]);
});

beforeEach(() => {
  delete (globalThis as Record<string, unknown>).__corsacAccess;
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
});

afterAll(async () => {
  const mine = await db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) like ${`%-${TAG}@invite.test`}`);
  if (mine.length > 0) await db.delete(adminEvents).where(inArray(adminEvents.subjectId, mine.map((u) => u.id)));
  await db.delete(userInvites).where(sql`${userInvites.email} like ${`%-${TAG}@invite.test`}`);
  // One statement: an agent's owner_user_id points at EXISTING, and the
  // foreign key is checked once the whole statement has run.
  await db.delete(users).where(sql`lower(${users.email}) like ${`%-${TAG}@invite.test`}`);
});

describe("POST /api/admin/members", () => {
  it("404s when no feed secret is configured", async () => {
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    const { POST } = await load();
    const res = await POST(invite({ email: address("off") }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_configured" });
  });

  it("refuses a bad signature", async () => {
    const { POST } = await load();
    const res = await POST(invite({ email: address("sig") }, { secret: "x".repeat(40) }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "bad_signature" });
  });

  it("refuses a stale timestamp", async () => {
    const { POST } = await load();
    const res = await POST(invite({ email: address("stale") }, { nowSec: Date.now() / 1000 - 3600 }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "stale_request" });
  });

  it("refuses an invitation addressed to another app", async () => {
    const { POST } = await load();
    const res = await POST(invite({ app: "pampas", email: address("wrong") }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "wrong_app" });
  });

  it("reports an existing account, matched whatever the case, and changes nothing", async () => {
    const { POST } = await load();
    const before = await userRow(EXISTING);
    // The row was stored as typed (`Existing-…`), the request shouts, and the
    // contract lowercases: still one person.
    const res = await POST(invite({ email: address("EXISTING"), role: "admin", name: "Renamed" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "exists", externalUserId: EXISTING, deactivated: false });
    expect(await userRow(EXISTING)).toEqual(before);
    expect(await liveInvites(address("existing"))).toHaveLength(0);
  });

  it("reports a deactivated account and never switches it back on", async () => {
    const { POST } = await load();
    const res = await POST(invite({ email: address("left"), role: "admin" }));
    expect(await res.json()).toEqual({ status: "exists", externalUserId: LEFT, deactivated: true });
    const row = await userRow(LEFT);
    expect(row.deactivatedAt).not.toBeNull();
    expect(row.role).toBe("member");
  });

  it("invites with the role, idempotently, and makes no account", async () => {
    const { POST } = await load();
    const email = address("new");
    const first = await POST(invite({ email, role: "admin" }));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ status: "invited", externalUserId: null });
    const again = await POST(invite({ email, role: "admin" }));
    expect(await again.json()).toEqual({ status: "invited", externalUserId: null });

    const live = await liveInvites(email);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ role: "admin", invitedBy: null });
    expect(await db.select().from(users).where(eq(users.email, email))).toHaveLength(0);
  });

  it("applies the invited role on the first central sign-in and marks the invitation used", async () => {
    const { POST } = await load();
    const email = address("claimed");
    await POST(invite({ email, role: "admin" }));

    // Past first boot (this file's EXISTING member): an invitation decides the role.
    const signIn = async (who: string, name: string | null) => {
      const user = await findOrCreateSsoUser(db, { email: who, name });
      if ("refuse" in user) throw new Error(`refused ${who}`);
      return user;
    };
    const user = await signIn(email.toUpperCase(), "Claimed");
    expect(user.role).toBe("admin");
    expect(await liveInvites(email)).toHaveLength(0);
    const [spent] = await db.select().from(userInvites).where(eq(userInvites.email, email));
    expect(spent!.usedAt).not.toBeNull();

    // Spent: signing in again keeps the account as it is, and a second address
    // nobody invited is a member.
    expect((await signIn(email, "Claimed")).id).toBe(user.id);
    const plain = await signIn(address("plain"), null);
    expect(plain.role).toBe("member");
    expect(await db.select().from(users).where(inArray(users.id, [user.id, plain.id]))).toHaveLength(2);
  });
});

/**
 * An agent (0033): Admin sends `kind: "agent"`, and
 * Corsac makes the user itself, because an agent never signs in to claim an
 * invitation. Fennec's `provisionAgent` is the model.
 */
describe("POST /api/admin/members for an agent", () => {
  const agentRow = async (email: string) => (await db.select().from(users).where(eq(users.email, email)))[0];
  const eventsFor = (id: string) => db.select().from(adminEvents).where(eq(adminEvents.subjectId, id));

  it("makes an agent row and answers created, then exists on a repeat", async () => {
    const { POST } = await load();
    const email = address("fox");
    // A person invited at the address earlier: the agent's row must not leave it claimable.
    await POST(invite({ email }));
    const first = await POST(invite({ email, kind: "agent", name: "Service identity" }));
    expect(first.status).toBe(200);
    const created = (await first.json()) as { status: string; externalUserId: string };
    expect(created.status).toBe("created");

    const row = (await agentRow(email))!;
    expect(row).toMatchObject({ id: created.externalUserId, kind: "agent", role: "member", passwordHash: null, name: "Service identity" });
    expect(await liveInvites(email)).toHaveLength(0);

    const again = await POST(invite({ email, kind: "agent", name: "Service identity" }));
    expect(await again.json()).toEqual({ status: "exists", externalUserId: row.id, deactivated: false });
    expect(await db.select().from(users).where(eq(users.email, email))).toHaveLength(1);
  });

  it("answers conflict at a person's address, and creates and changes nothing", async () => {
    const { POST } = await load();
    const before = await userRow(EXISTING);
    const res = await POST(invite({ email: address("existing"), kind: "agent" }));
    expect(await res.json()).toEqual({ status: "conflict", externalUserId: null });
    expect(await userRow(EXISTING)).toEqual(before);
    expect(await db.select().from(users).where(sql`lower(${users.email}) = ${address("existing")}`)).toHaveLength(1);
  });

  it("clamps a request for admin to member, and records that it did", async () => {
    const { POST } = await load();
    const email = address("clamped");
    const res = await POST(invite({ email, kind: "agent", role: "admin" }));
    const { externalUserId } = (await res.json()) as { externalUserId: string };
    expect((await agentRow(email))!.role).toBe("member");
    const [event] = await eventsFor(externalUserId);
    expect(event).toMatchObject({
      actorUserId: null,
      action: "user.agent_provisioned",
      detail: { email, role: "member", requestedRole: "admin", clamped: true },
    });
  });

  it("records the owner Admin names when Corsac knows them, and drops one it does not", async () => {
    const { POST } = await load();
    const owned = await POST(invite({ email: address("owned"), kind: "agent", ownerAppUserId: EXISTING }));
    expect(((await owned.json()) as { status: string }).status).toBe("created");
    expect((await agentRow(address("owned")))!.ownerUserId).toBe(EXISTING);

    const stranger = await POST(invite({ email: address("unowned"), kind: "agent", ownerAppUserId: "usr_nobody_here" }));
    expect(((await stranger.json()) as { status: string }).status).toBe("created");
    expect((await agentRow(address("unowned")))!.ownerUserId).toBeNull();
  });
});

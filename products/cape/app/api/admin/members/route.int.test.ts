import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { MEMBER_INVITATION_PATH } from "@codefox/shared/contracts/provision.ts";
import { SIGNATURE_HEADER, signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { db } from "@/lib/db/client";
import { accessLog, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

/**
 * Codefox Admin's member invitation, end to end: a real signature over a real request against the real database.
 * The attacks it names: a forged or stale or misaddressed signature, an invitation for a person (writes nothing),
 * an agent invitation at a person's address (never linked, never turned into an agent), and an agent that asks for
 * admin (made the lowest member role regardless).
 */
const SECRET = "i".repeat(40);
const TAG = newId("usr").toLowerCase();
const address = (name: string) => `${name}-${TAG}@invite.test`;
const PERSON = newId("usr");

function invite(body: Record<string, unknown>, opts: { secret?: string; nowSec?: number } = {}): Request {
  const raw = JSON.stringify({ v: 1, app: "cape", identityId: "idn_test", name: null, role: "member", ...body });
  const ts = String(Math.floor(opts.nowSec ?? Date.now() / 1000));
  return new Request(`http://localhost:3000${MEMBER_INVITATION_PATH}`, {
    method: "POST",
    body: raw,
    headers: {
      "content-type": "application/json",
      [TIMESTAMP_HEADER]: ts,
      [SIGNATURE_HEADER]: signBody(signedGatewayPayload(ts, "cape", MEMBER_INVITATION_PATH, raw), opts.secret ?? SECRET),
    },
  });
}

const load = async () => {
  vi.resetModules(); // env() and the feed's globalThis fold both cache
  return import("./route");
};
const rowsAt = (email: string) => db.select().from(users).where(sql`lower(${users.email}) = ${email}`);

beforeAll(async () => {
  await db.insert(users).values({ id: PERSON, email: address("Person"), name: "Person", role: "member" });
});

beforeEach(() => {
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
});

afterAll(async () => {
  // access_log is append-only (0070): its rows stay, named for users that are gone.
  await db.delete(users).where(sql`lower(${users.email}) like ${`%-${TAG}@invite.test`}`);
});

describe("POST /api/admin/members", () => {
  it("404s when no feed secret is configured", async () => {
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    delete process.env.CODEFOX_AUTH_ORIGIN;
    const { POST } = await load();
    const res = await POST(invite({ email: address("off"), kind: "agent" }));
    expect(res.status).toBe(404);
    expect(await rowsAt(address("off"))).toHaveLength(0);
  });

  it("refuses a bad signature and creates nothing", async () => {
    const { POST } = await load();
    const res = await POST(invite({ email: address("sig"), kind: "agent" }, { secret: "x".repeat(40) }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "bad_signature" });
    expect(await rowsAt(address("sig"))).toHaveLength(0);
  });

  it("refuses a stale timestamp", async () => {
    const { POST } = await load();
    const res = await POST(invite({ email: address("stale"), kind: "agent" }, { nowSec: Date.now() / 1000 - 3600 }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "stale_request" });
    expect(await rowsAt(address("stale"))).toHaveLength(0);
  });

  it("refuses an invitation addressed to another app", async () => {
    const { POST } = await load();
    const res = await POST(invite({ app: "corsac", email: address("wrong"), kind: "agent" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "wrong_app" });
    expect(await rowsAt(address("wrong"))).toHaveLength(0);
  });

  it("an invitation for a person creates no row", async () => {
    const { POST } = await load();
    const res = await POST(invite({ email: address("newperson"), role: "admin" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "invited", externalUserId: null });
    expect(await rowsAt(address("newperson"))).toHaveLength(0);
  });

  it("reports an existing person, whatever the case, and changes nothing", async () => {
    const { POST } = await load();
    const [before] = await rowsAt(address("person"));
    const res = await POST(invite({ email: address("PERSON"), role: "admin", name: "Renamed" }));
    expect(await res.json()).toEqual({ status: "exists", externalUserId: PERSON, deactivated: false });
    expect((await rowsAt(address("person")))[0]).toEqual(before);
  });

  it("an agent invitation creates a member-level, non-admin agent with no password, audited as Codefox Admin, and is idempotent", async () => {
    const { POST } = await load();
    const email = address("fox");
    const res = await POST(invite({ email, kind: "agent", role: "admin", name: "Fox" }));
    expect(res.status).toBe(200);
    const created = await res.json();
    expect(created).toMatchObject({ status: "created" });
    const [row] = await rowsAt(email);
    expect(created.externalUserId).toBe(row!.id);
    expect(row).toMatchObject({ kind: "agent", role: "member", teamLead: false, passwordHash: null, deactivatedAt: null, name: "Fox" });
    const [audit] = await db.select().from(accessLog).where(eq(accessLog.subject, `user:${row!.id}`));
    expect(audit).toMatchObject({ userId: null, app: "codefox-admin", action: "admin.agent.provision" });

    const again = await POST(invite({ email: email.toUpperCase(), kind: "agent" }));
    expect(await again.json()).toEqual({ status: "exists", externalUserId: row!.id, deactivated: false });
    expect(await rowsAt(email)).toHaveLength(1);
  });

  it("an agent invitation at a person's address is a conflict: nothing created, linked or changed", async () => {
    const { POST } = await load();
    const [before] = await rowsAt(address("person"));
    const res = await POST(invite({ email: address("person"), kind: "agent" }));
    expect(await res.json()).toEqual({ status: "conflict", externalUserId: null });
    expect((await rowsAt(address("person")))[0]).toEqual(before);
    expect(before!.kind).toBe("person");
  });

  it("two agent invitations racing make one agent", async () => {
    const { POST } = await load();
    const email = address("race");
    const results = await Promise.all([POST(invite({ email, kind: "agent" })), POST(invite({ email, kind: "agent" }))]);
    const bodies = await Promise.all(results.map(r => r.json()));
    expect(bodies.map(b => b.status).sort()).toEqual(["created", "exists"]);
    expect(await rowsAt(email)).toHaveLength(1);
  });

  it("the database itself refuses an agent a password, a manager role or a lead flag", async () => {
    const { POST } = await load();
    await POST(invite({ email: address("db"), kind: "agent" }));
    const [row] = await rowsAt(address("db"));
    await expect(db.update(users).set({ passwordHash: "x" }).where(eq(users.id, row!.id))).rejects.toThrow();
    await expect(db.update(users).set({ role: "admin" }).where(eq(users.id, row!.id))).rejects.toThrow();
    await expect(db.update(users).set({ teamLead: true }).where(eq(users.id, row!.id))).rejects.toThrow();
  });
});

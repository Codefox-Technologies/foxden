import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /api/settings/members (the People page's Invite) through the real
 * route and a real Postgres. An address no door of this box would let in is
 * refused here, to the manager, with nothing written: before, the invitation
 * was created and the invitee met the refusal when they tried to use it.
 */

const mocks = vi.hoisted(() => ({ getSessionCtx: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.getSessionCtx }));

const saved = {
  ALLOWED_EMAIL_DOMAINS: process.env.ALLOWED_EMAIL_DOMAINS,
  ARCTIC_ADMISSION: process.env.ARCTIC_ADMISSION,
  CODEFOX_AUTH_ISSUER: process.env.CODEFOX_AUTH_ISSUER,
};

const { createTestDatabase } = await import("./pg");
const testDb = await createTestDatabase();
const { applySchema, getDb } = await import("@/lib/db");
const { POST } = await import("@/app/api/settings/members/route");
await applySchema();

const ORG = "org_acme_test";
const manager = { userId: "u_boss", orgId: ORG, role: "admin" as const, email: "boss@acme.test" };

const invite = (email: string) =>
  POST(
    new Request("http://app.test/api/settings/members", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    }),
  );

beforeEach(async () => {
  const db = getDb()!;
  await db`delete from user_invites`;
  await db`delete from users`;
  await db`delete from organizations`;
  await db`insert into organizations (id, domain, name) values (${ORG}, 'acme.test', 'Acme')`;
  await db`insert into users (id, email, org_id, role) values ('u_boss', 'boss@acme.test', ${ORG}, 'admin')`;
  process.env.ALLOWED_EMAIL_DOMAINS = "acme.test";
  delete process.env.ARCTIC_ADMISSION;
  delete process.env.CODEFOX_AUTH_ISSUER;
  mocks.getSessionCtx.mockResolvedValue(manager);
});

afterAll(async () => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await testDb.drop();
});

const invites = async () => getDb()!<{ email: string }[]>`select email from user_invites`;

describe("POST /api/settings/members", () => {
  it("refuses an address at a domain this workspace does not admit, and writes nothing", async () => {
    const res = await invite("x@evil.test");
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      code: "invitation_refused",
      error:
        "x@evil.test cannot be invited: addresses at evil.test cannot sign in to this workspace. " +
        "This workspace admits addresses at acme.test.",
    });
    expect(await invites()).toEqual([]);
  });

  it("invites an address at an admitted domain, with the link token", async () => {
    const res = await invite("new@acme.test");
    expect(res.status).toBe(200);
    expect((await res.json()).token).toEqual(expect.any(String));
    expect(await invites()).toEqual([{ email: "new@acme.test" }]);
  });

  it("invites any domain under invite-only admission, where the invitation is the rule", async () => {
    process.env.ARCTIC_ADMISSION = "members";
    expect((await invite("contractor@other.test")).status).toBe(200);
  });
});

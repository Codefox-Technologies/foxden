import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MEMBER_INVITATION_PATH } from "@codefox/shared/contracts/provision.ts";
import { SIGNATURE_HEADER, signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";

/**
 * POST /api/admin/members through the real route, against a real Postgres
 * (tests/pg.ts), plus the middleware matcher that must let it through.
 */
vi.mock("server-only", () => ({}));
// The middleware's own auth wiring is not under test here — only its matcher.
vi.mock("next-auth", () => ({ default: () => ({ auth: () => undefined }) }));
vi.mock("@/auth.config", () => ({ default: {} }));

const SECRET = "member-invitation-arctic-secret-0123456789";
process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
process.env.CODEFOX_AUTH_ORIGIN = "https://admin.test.invalid";

const { createTestDatabase } = await import("./pg");
const testDb = await createTestDatabase();
const { applySchema, getDb } = await import("@/lib/db");
const { POST } = await import("@/app/api/admin/members/route");
const { listMembers, listPendingInvites, provisionAgent } = await import("@/lib/members");
const { admitIdentity } = await import("@/lib/admission");
const { upsertOrgAndUser } = await import("@/lib/tenancy");
const { config } = await import("@/proxy");
await applySchema();

const ORG = "org_acme_test";

function invite(
  body: Record<string, unknown>,
  opts: { secret?: string; nowSec?: number } = {},
): Request {
  const raw = JSON.stringify({ v: 1, app: "recall", identityId: "idn_test", name: null, role: "member", ...body });
  const ts = String(Math.floor(opts.nowSec ?? Date.now() / 1000));
  return new Request(`http://app.test${MEMBER_INVITATION_PATH}`, {
    method: "POST",
    body: raw,
    headers: {
      "content-type": "application/json",
      [TIMESTAMP_HEADER]: ts,
      [SIGNATURE_HEADER]: signBody(
        signedGatewayPayload(ts, "recall", MEMBER_INVITATION_PATH, raw),
        opts.secret ?? SECRET,
      ),
    },
  });
}

async function userRow(id: string) {
  const [row] = await getDb()!`select * from users where id = ${id}`;
  return row;
}

beforeEach(async () => {
  const db = getDb()!;
  await db`delete from users`;
  await db`delete from user_invites`;
  await db`delete from organizations`;
  await db`insert into organizations (id, domain, name) values (${ORG}, 'acme.test', 'Acme')`;
  await db`insert into users ${db([
    { id: "u_founder", email: "founder@acme.test", name: "Founder", org_id: ORG, role: "admin", deactivated_at: null },
    { id: "u_member", email: "member@acme.test", name: "Member", org_id: ORG, role: "member", deactivated_at: null },
    { id: "u_left", email: "left@acme.test", name: "Left", org_id: ORG, role: "member", deactivated_at: "2026-09-01T00:00:00.000Z" },
  ])}`;
});

afterAll(async () => {
  await testDb.drop();
});

describe("POST /api/admin/members", () => {
  it("refuses a bad signature", async () => {
    const res = await POST(invite({ email: "new@acme.test" }, { secret: "x".repeat(40) }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "bad_signature" });
  });

  it("refuses a stale timestamp", async () => {
    const res = await POST(invite({ email: "new@acme.test" }, { nowSec: Date.now() / 1000 - 3600 }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "stale_request" });
  });

  it("refuses an invitation addressed to another app", async () => {
    const res = await POST(invite({ app: "fennec", email: "new@acme.test" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "wrong_app" });
  });

  it("refuses, before writing anything, an invitation no door of this box would honour", async () => {
    const saved = { domains: process.env.ALLOWED_EMAIL_DOMAINS, issuer: process.env.CODEFOX_AUTH_ISSUER };
    process.env.ALLOWED_EMAIL_DOMAINS = "acme.test";
    delete process.env.CODEFOX_AUTH_ISSUER;
    try {
      const res = await POST(invite({ email: "x@evil.test" }));
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ code: "invitation_refused", error: expect.stringContaining("evil.test") });
      expect(await listPendingInvites(ORG)).toHaveLength(0);
      // Signing in through Codefox Auth, the console decides: the same address is invited.
      process.env.CODEFOX_AUTH_ISSUER = "https://admin.test.invalid";
      const ok = await POST(invite({ email: "x@evil.test" }));
      expect(await ok.json()).toEqual({ status: "invited", externalUserId: null });
    } finally {
      if (saved.domains === undefined) delete process.env.ALLOWED_EMAIL_DOMAINS;
      else process.env.ALLOWED_EMAIL_DOMAINS = saved.domains;
      if (saved.issuer === undefined) delete process.env.CODEFOX_AUTH_ISSUER;
      else process.env.CODEFOX_AUTH_ISSUER = saved.issuer;
    }
  });

  it("reports an existing account and changes nothing", async () => {
    const before = await userRow("u_member");
    const res = await POST(invite({ email: "member@acme.test", role: "admin", name: "Renamed" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "exists", externalUserId: "u_member", deactivated: false });
    expect(await userRow("u_member")).toEqual(before);
    expect(await listPendingInvites(ORG)).toHaveLength(0);
  });

  it("matches an existing account whatever the case of the address", async () => {
    const res = await POST(invite({ email: "Member@ACME.test" }));
    expect(await res.json()).toMatchObject({ status: "exists", externalUserId: "u_member" });
  });

  it("reports a deactivated account and never switches it back on", async () => {
    const res = await POST(invite({ email: "left@acme.test", role: "admin" }));
    expect(await res.json()).toEqual({ status: "exists", externalUserId: "u_left", deactivated: true });
    const row = await userRow("u_left");
    expect(row!.deactivated_at).not.toBeNull();
    expect(row!.role).toBe("member");
  });

  it("invites a new address with the role, applied on first sign-in, and is idempotent", async () => {
    const first = await POST(invite({ email: "new@acme.test", role: "admin" }));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ status: "invited", externalUserId: null });
    const again = await POST(invite({ email: "new@acme.test", role: "admin" }));
    expect(await again.json()).toEqual({ status: "invited", externalUserId: null });

    // Filed in the org the address signs in to (acme.test → org_acme_test),
    // with nobody as the inviter.
    const live = await listPendingInvites(ORG);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ email: "new@acme.test", role: "admin", invitedBy: null });
    // No account until they sign in, so an invited admin never counts.
    expect((await listMembers(ORG)).map((m) => m.email)).not.toContain("new@acme.test");

    const user = await upsertOrgAndUser({ email: "new@acme.test", name: "New" });
    expect(user.role).toBe("admin");
    expect(await listPendingInvites(ORG)).toHaveLength(0);
  });
});

describe("POST /api/admin/members, kind: agent", () => {
  it("creates the agent's user in its email domain's org, as a member, and answers created", async () => {
    const res = await POST(invite({ email: "fox@acme.test", role: "admin", name: "Fox", kind: "agent" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ status: "created" });
    expect(body.externalUserId).toMatch(/^usr_/);

    const row = await userRow(body.externalUserId);
    // Clamped to member whatever Admin asked, and in the org the suite token's
    // `app_user_id` will resolve it to.
    expect(row).toMatchObject({ email: "fox@acme.test", name: "Fox", org_id: ORG, role: "member", kind: "agent" });
    expect(await listPendingInvites(ORG)).toHaveLength(0);
  });

  it("creates the org when the agent is the first account from its domain", async () => {
    const res = await POST(invite({ email: "fox@agents.acme.test", name: null, kind: "agent" }));
    const body = await res.json();
    expect(body.status).toBe("created");
    const row = await userRow(body.externalUserId);
    expect(row).toMatchObject({ org_id: "org_agents_acme_test", name: "Codefox agent", kind: "agent" });
  });

  it("refuses with 422, not a 500, an agent whose domain derives another domain's org id", async () => {
    // `foo-bar.test` and `foo.bar.test` both derive org_foo_bar_test.
    const db = getDb()!;
    await db`insert into organizations (id, domain, name) values ('org_foo_bar_test', 'foo.bar.test', 'Foo')`;
    const res = await POST(invite({ email: "fox@foo-bar.test", kind: "agent" }));
    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe("org_domain_mismatch");
    const [row] = await db`select 1 from users where email = 'fox@foo-bar.test'`;
    expect(row).toBeUndefined();
  });

  it("answers exists with the same id when the agent is invited again", async () => {
    const first = await (await POST(invite({ email: "fox@acme.test", kind: "agent" }))).json();
    const again = await POST(invite({ email: "Fox@ACME.test", kind: "agent" }));
    expect(await again.json()).toEqual({ status: "exists", externalUserId: first.externalUserId, deactivated: false });
    expect(await getDb()!`select id from users where email = 'fox@acme.test'`).toHaveLength(1);
  });

  it("answers conflict, naming nobody, when a person holds the address", async () => {
    const before = await userRow("u_member");
    const res = await POST(invite({ email: "member@acme.test", kind: "agent" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "conflict", externalUserId: null });
    expect(await userRow("u_member")).toEqual(before);
  });

  it("loses a race to a person as a conflict and to the same agent as exists", async () => {
    // The pre-check saw nothing; the row arrived before the insert.
    const db = getDb()!;
    await db`insert into users (id, email, org_id) values ('u_raced', 'raced@acme.test', ${ORG})`;
    expect(await provisionAgent(db, { orgId: ORG, email: "raced@acme.test", name: null })).toEqual({
      status: "conflict",
      externalUserId: null,
    });
    const made = await provisionAgent(db, { orgId: ORG, email: "fox@acme.test", name: "Fox" });
    expect(made.status).toBe("created");
    expect(await provisionAgent(db, { orgId: ORG, email: "fox@acme.test", name: "Fox" })).toEqual({
      status: "exists",
      externalUserId: made.externalUserId,
      deactivated: false,
    });
  });

  it("leaves the person path unchanged when kind is person", async () => {
    const res = await POST(invite({ email: "new@acme.test", kind: "person" }));
    expect(await res.json()).toEqual({ status: "invited", externalUserId: null });
    expect(await listPendingInvites(ORG)).toHaveLength(1);
  });

  it("refuses a sign-in at an agent's address and leaves its row alone", async () => {
    const { externalUserId } = await (await POST(invite({ email: "fox@acme.test", name: "Fox", kind: "agent" }))).json();
    const before = await userRow(externalUserId);
    const link = vi.fn(async () => {});
    expect(await admitIdentity({ email: "fox@acme.test", name: "Somebody" }, link)).toEqual({
      ok: false,
      reason: "access_denied",
    });
    expect(link).not.toHaveBeenCalled();
    expect(await userRow(externalUserId)).toEqual(before);
  });
});

describe("middleware", () => {
  it("lets the invitation through without a session redirect", () => {
    const [matcher] = config.matcher;
    const matched = (path: string) => new RegExp(`^${matcher}$`).test(path);
    expect(matched(MEMBER_INVITATION_PATH)).toBe(false);
    expect(matched("/api/admin/mirror")).toBe(false);
    // Excluded by full path: the rest of api/admin still needs a session.
    expect(matched("/api/admin/other")).toBe(true);
    expect(matched("/meetings")).toBe(true);
  });
});

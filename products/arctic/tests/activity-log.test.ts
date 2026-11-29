import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activityPageSchema, activityRequest } from "@codefox/shared/contracts/activity.ts";

/**
 * Arctic's activity log against a real Postgres (tests/pg.ts): a role change through the real settings route keeps
 * a row; the managers' page reads it newest first with the actor's name; Codefox Admin's read
 * (GET /api/admin/activity, `answerActivity`) gets the same rows oldest first as ids and keys only, and pages
 * after its position without skipping or repeating; the middleware lets Admin's signed read through.
 */
vi.mock("server-only", () => ({}));
vi.mock("next-auth", () => ({ default: () => ({ auth: () => undefined }) }));
vi.mock("@/auth.config", () => ({ default: {} }));

const SECRET = "activity-log-arctic-secret-0123456789abcdef";
process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
process.env.CODEFOX_AUTH_ORIGIN = "https://admin.test.invalid";

const ORG = "org_acme_test";
// Who the routes see as signed in: the session is not under test here.
const session = vi.hoisted(() => ({ caller: { userId: "u_founder", orgId: "org_acme_test", role: "admin" as "admin" | "member", email: "founder@acme.test" } }));
vi.mock("@/lib/auth", () => ({ getSessionCtx: async () => session.caller }));

const { createTestDatabase } = await import("./pg");
const testDb = await createTestDatabase();
const { applySchema, getDb } = await import("@/lib/db");
await applySchema();
const { recordActivity, activityPage } = await import("@/lib/activity");
const { GET: adminRead } = await import("@/app/api/admin/activity/route");
const { GET: settingsRead } = await import("@/app/api/settings/activity/route");
const { PATCH: patchMember } = await import("@/app/api/settings/members/[id]/route");
const { config } = await import("@/proxy");

afterAll(() => testDb.drop());

beforeEach(async () => {
  const db = getDb()!;
  session.caller = { userId: "u_founder", orgId: ORG, role: "admin", email: "founder@acme.test" };
  await db`delete from activity_log`;
  await db`delete from users`;
  await db`delete from organizations`;
  await db`insert into organizations (id, domain, name) values (${ORG}, 'acme.test', 'Acme')`;
  await db`insert into organizations (id, domain, name) values ('org_other', 'other.test', 'Other')`;
  await db`insert into users ${db([
    { id: "u_founder", email: "founder@acme.test", name: "Founder", org_id: ORG, role: "admin" },
    { id: "u_member", email: "member@acme.test", name: "Member", org_id: ORG, role: "member" },
  ])}`;
});

const ask = (after: string | null, limit = 200) => {
  const { url, headers } = activityRequest("http://app.test", SECRET, after, limit);
  return new Request(url, { headers });
};

describe("the activity log", () => {
  it("keeps a role change made on People, and shows it to the managers with who did it", async () => {
    const res = await patchMember(new Request("http://app.test/api/settings/members/u_member", { method: "PATCH", body: JSON.stringify({ role: "admin" }) }), {
      params: Promise.resolve({ id: "u_member" }),
    });
    expect(res.status).toBe(200);
    const page = await activityPage(ORG, null);
    expect(page.entries).toHaveLength(1);
    expect(page.entries[0]).toMatchObject({
      action: "member.role_changed",
      label: "Changed a person's level",
      actor: { kind: "person", name: "Founder", email: "founder@acme.test" },
      subject: { type: "user", id: "u_member" },
    });
  });

  it("keeps nothing for a refused change", async () => {
    session.caller = { ...session.caller, role: "member" };
    const res = await patchMember(new Request("http://app.test/x", { method: "PATCH", body: JSON.stringify({ role: "admin" }) }), {
      params: Promise.resolve({ id: "u_member" }),
    });
    expect(res.status).toBe(403);
    expect((await activityPage(ORG, null)).entries).toHaveLength(0);
  });

  it("pages a workspace's log newest first, and never shows another workspace's", async () => {
    for (let i = 0; i < 5; i++) await recordActivity({ orgId: ORG, actorId: "u_founder", action: "glossary.changed" });
    await recordActivity({ orgId: "org_other", actorId: null, action: "brand.changed" });
    const first = await activityPage(ORG, null, 3);
    expect(first.entries).toHaveLength(3);
    expect(first.next).not.toBeNull();
    const second = await activityPage(ORG, first.next, 3);
    expect(second.entries).toHaveLength(2);
    expect(second.next).toBeNull();
    const all = [...first.entries, ...second.entries];
    expect(new Set(all.map((e) => e.id)).size).toBe(5);
    const times = all.map((e) => e.at);
    expect(times).toEqual([...times].sort().reverse());
  });

  it("answers the managers' page for managers only", async () => {
    await recordActivity({ orgId: ORG, actorId: "u_founder", action: "invite.created", subjectType: "invite", subjectId: "inv_1" });
    expect((await settingsRead(new Request("http://app.test/api/settings/activity"))).status).toBe(200);
    session.caller = { ...session.caller, role: "member" };
    expect((await settingsRead(new Request("http://app.test/api/settings/activity"))).status).toBe(403);
  });

  it("names Arctic itself, not a person, when nobody signed in acted", async () => {
    await recordActivity({ orgId: ORG, actorId: "system", action: "server.settings_changed" });
    expect((await activityPage(ORG, null)).entries[0]?.actor).toEqual({ kind: "system", name: null, email: null });
  });
});

describe("GET /api/admin/activity", () => {
  it("gives Admin the server's rows oldest first, as ids and keys only, and pages after its position", async () => {
    for (let i = 0; i < 3; i++) await recordActivity({ orgId: ORG, actorId: "u_founder", action: "member.role_changed", subjectType: "user", subjectId: `u_${i}` });
    await recordActivity({ orgId: "org_other", actorId: null, action: "brand.changed" });

    const one = activityPageSchema.parse(await (await adminRead(ask(null, 2))).json());
    expect(one.app).toBe("recall");
    expect(one.entries.map((e) => e.subject.id)).toEqual(["u_0", "u_1"]);
    expect(one.entries[0]).toMatchObject({ action: "member.role_changed", actor: { kind: "person", ref: "u_founder" }, subject: { type: "user" } });
    expect(JSON.stringify(one)).not.toContain("founder@acme.test");
    expect(JSON.stringify(one)).not.toContain("Founder");

    const two = activityPageSchema.parse(await (await adminRead(ask(one.next))).json());
    expect(two.entries.map((e) => e.action)).toEqual(["member.role_changed", "brand.changed"]);
    expect(two.entries[1]!.actor).toEqual({ kind: "system", ref: null });

    const none = activityPageSchema.parse(await (await adminRead(ask(two.next))).json());
    expect(none.entries).toEqual([]);
    expect(none.next).toBe(two.next);
  });

  it("refuses an unsigned read, and has no route while Admin is not connected", async () => {
    expect((await adminRead(new Request("http://app.test/api/admin/activity"))).status).toBe(401);
    const secret = process.env.CODEFOX_AUTH_FEED_SECRET;
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    try {
      expect((await adminRead(ask(null))).status).toBe(404);
    } finally {
      process.env.CODEFOX_AUTH_FEED_SECRET = secret;
    }
  });

  it("is let through the middleware without a session redirect", () => {
    const [matcher] = config.matcher;
    expect(new RegExp(`^${matcher}$`).test("/api/admin/activity")).toBe(false);
    expect(new RegExp(`^${matcher}$`).test("/api/admin/other")).toBe(true);
  });
});

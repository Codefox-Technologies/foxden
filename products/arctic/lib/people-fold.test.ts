import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Codefox Admin as the master for Arctic's people (`PEOPLE_MANAGED_BY=admin`),
 * against a real Postgres database.
 *
 * Who the fold changes is the shared kit's (`people-master.ts`, tested there).
 * What is tested here is Arctic's half: that every write lands through the
 * People setters, so the last-admin rule holds across orgs on one box; that an
 * agent and a person with no live grant are left alone; and that with the
 * switch unset, or refused (Foxden Cloud), nothing is written at all.
 */

const grants = new Map<string, { role: string; grantedAt: string }>();
vi.mock("./access", () => ({ liveGrants: vi.fn(async () => grants) }));

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();

const { applySchema, getDb } = await import("./db");
const { listMembers } = await import("./members");
const { foldSignInRoleFromAdmin, syncPeopleFromAdmin } = await import("./people-fold");

await applySchema();

const ACME = "org_acme";
const BETA = "org_beta";

const ADMIN_ENV = {
  PEOPLE_MANAGED_BY: "admin",
  CODEFOX_AUTH_ISSUER: "https://admin.example.test",
  CODEFOX_AUTH_ORIGIN: "https://admin.example.test",
  CODEFOX_AUTH_FEED_SECRET: "feed-secret",
  ACCESS_ENFORCEMENT: "enforce",
  ARCTIC_ADMISSION: "",
  MEMBERSHIP_ADMIN_URL: "",
};
const previous = Object.fromEntries(Object.keys(ADMIN_ENV).map((k) => [k, process.env[k]]));

function setEnv(values: Record<string, string>): void {
  Object.assign(process.env, values);
}

async function seed(): Promise<void> {
  const db = getDb()!;
  await db`delete from users`;
  await db`delete from organizations`;
  await db`insert into organizations (id, domain, name) values (${ACME}, 'acme.test', 'Acme'), (${BETA}, 'beta.test', 'Beta')`;
  await db`insert into users ${db([
    { id: "u_founder", email: "founder@acme.test", name: "Founder", org_id: ACME, role: "admin", kind: "person", created_at: "2026-01-01T00:00:00.000Z" },
    { id: "u_member", email: "member@acme.test", name: "Member", org_id: ACME, role: "member", kind: "person", created_at: "2026-02-01T00:00:00.000Z" },
    { id: "u_agent", email: "agent@acme.test", name: "Agent", org_id: ACME, role: "member", kind: "agent", created_at: "2026-03-01T00:00:00.000Z" },
    { id: "u_beta", email: "boss@beta.test", name: "Beta", org_id: BETA, role: "admin", kind: "person", created_at: "2026-01-01T00:00:00.000Z" },
  ])}`;
}

const grant = (role: string, grantedAt = "2026-10-01T00:00:00.000Z") => ({ role, grantedAt });
const roleOf = async (orgId: string, id: string) => (await listMembers(orgId)).find((m) => m.id === id);

beforeEach(async () => {
  grants.clear();
  setEnv(ADMIN_ENV);
  await seed();
});

afterEach(() => {
  for (const [k, v] of Object.entries(previous)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

afterAll(() => testDb.drop());

describe("syncPeopleFromAdmin", () => {
  it("brings each person's role to Admin's live grant, in whichever org they are", async () => {
    grants.set("u_member", grant("admin"));
    grants.set("u_beta", grant("admin"));
    expect(await syncPeopleFromAdmin()).toEqual({ changed: 1, refused: 0, reactivated: 0 });
    expect((await roleOf(ACME, "u_member"))?.role).toBe("admin");
  });

  it("moves the manager badge (promotion first), but never demotes an org's last active manager", async () => {
    grants.set("u_founder", grant("member"));
    grants.set("u_member", grant("admin"));
    grants.set("u_beta", grant("member"));
    expect(await syncPeopleFromAdmin()).toEqual({ changed: 2, refused: 1, reactivated: 0 });
    expect((await roleOf(ACME, "u_founder"))?.role).toBe("member");
    expect((await roleOf(ACME, "u_member"))?.role).toBe("admin");
    expect((await roleOf(BETA, "u_beta"))?.role).toBe("admin");
  });

  it("leaves an agent, a person with no live grant and an unknown word alone", async () => {
    grants.set("u_agent", grant("admin"));
    grants.set("u_founder", grant("owner"));
    expect(await syncPeopleFromAdmin()).toEqual({ changed: 0, refused: 0, reactivated: 0 });
    expect((await roleOf(ACME, "u_agent"))?.role).toBe("member");
  });

  it("switches back on a person deactivated before Admin's grant, never one deactivated after it", async () => {
    await getDb()!`update users set deactivated_at = '2026-09-01T00:00:00.000Z' where id = 'u_member'`;
    grants.set("u_member", grant("member", "2026-08-01T00:00:00.000Z"));
    expect((await syncPeopleFromAdmin()).reactivated).toBe(0);
    grants.set("u_member", grant("member", "2026-10-01T00:00:00.000Z"));
    expect((await syncPeopleFromAdmin()).reactivated).toBe(1);
    expect((await roleOf(ACME, "u_member"))?.status).toBe("active");
  });

  it("writes nothing while Arctic manages its own people, or when admin is refused beside Foxden Cloud", async () => {
    grants.set("u_member", grant("admin"));
    setEnv({ PEOPLE_MANAGED_BY: "" });
    expect(await syncPeopleFromAdmin()).toEqual({ changed: 0, refused: 0, reactivated: 0 });
    setEnv({ PEOPLE_MANAGED_BY: "admin", CODEFOX_AUTH_ISSUER: "https://cloud.example.test/sso/inst_1", ARCTIC_ADMISSION: "members" });
    expect(await syncPeopleFromAdmin()).toEqual({ changed: 0, refused: 0, reactivated: 0 });
    expect((await roleOf(ACME, "u_member"))?.role).toBe("member");
  });
});

describe("foldSignInRoleFromAdmin", () => {
  it("applies the assertion's app_role and says which role the row now holds", async () => {
    expect(await foldSignInRoleFromAdmin("u_member", "admin")).toBe("admin");
    expect((await roleOf(ACME, "u_member"))?.role).toBe("admin");
  });

  it("keeps the last manager, and ignores an unknown word", async () => {
    expect(await foldSignInRoleFromAdmin("u_founder", "member")).toBeNull();
    expect(await foldSignInRoleFromAdmin("u_member", "owner")).toBeNull();
    expect((await roleOf(ACME, "u_founder"))?.role).toBe("admin");
  });

  it("does nothing under Foxden Cloud's issuer, whatever the assertion says", async () => {
    setEnv({ CODEFOX_AUTH_ISSUER: "https://cloud.example.test/sso/inst_1" });
    expect(await foldSignInRoleFromAdmin("u_member", "admin")).toBeNull();
    expect((await roleOf(ACME, "u_member"))?.role).toBe("member");
  });
});

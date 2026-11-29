import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TenancyPolicy } from "@codefox/shared/tenancy";

// `lib/tenancy-store.ts` and its dependencies start with `import "server-only"` —
// stub the guard.
vi.mock("server-only", () => ({}));

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const previousAdmins = process.env.ADMIN_EMAILS;

afterAll(async () => {
  process.env.DATABASE_URL = testDb.url;
  await testDb.drop();
  if (previousAdmins === undefined) delete process.env.ADMIN_EMAILS;
  else process.env.ADMIN_EMAILS = previousAdmins;
});

const POLICY: TenancyPolicy = { allowedDomains: ["codefox.ai"], adminEmails: ["boss@codefox.ai"] };

/**
 * Load a fresh module graph in one DB mode: with the file's test database
 * (emptied, so every case starts from no rows) or with DATABASE_URL unset.
 */
async function load(withDb: boolean) {
  vi.resetModules();
  if (withDb) process.env.DATABASE_URL = testDb.url;
  else delete process.env.DATABASE_URL;
  const [{ dbTenancyStore }, { applySchema, getDb }, tenancy] = await Promise.all([
    import("./tenancy-store"),
    import("./db"),
    import("./tenancy"),
  ]);
  if (withDb) {
    await applySchema();
    const db = getDb()!;
    await db`delete from user_invites`;
    await db`delete from users`;
    await db`delete from organizations`;
  }
  return { store: dbTenancyStore(POLICY), tenancy, db: getDb() };
}

function provisionInput(over: Partial<Parameters<Awaited<ReturnType<typeof load>>["store"]["provision"]>[0]> = {}) {
  return {
    email: "alice@codefox.ai",
    name: "Alice",
    image: null,
    orgId: "org_codefox_ai",
    orgDomain: "codefox.ai",
    orgName: "Codefox",
    role: "member" as const,
    ...over,
  };
}

beforeEach(() => {
  process.env.ADMIN_EMAILS = "boss@codefox.ai";
});

describe("dbTenancyStore — no database (zero-config / demo mode)", () => {
  it("synthesizes a user instead of returning null", async () => {
    // The attack this is not: it is the outage it would be. `derivedStore()`
    // returns null here, which means the jwt callback never stamps an orgId,
    // which means `session.user.orgId` is "" and getSessionCtx() returns null —
    // a 401 on all 33 authenticated routes, on a deploy advertised as a no-op.
    const { store } = await load(false);
    expect(await store.getUserByEmail("alice@codefox.ai")).toEqual({
      id: "usr_org_codefox_ai",
      email: "alice@codefox.ai",
      orgId: "org_codefox_ai",
      role: "member",
    });
  });

  it("derives the same org sign-in resolves, so an explicitly mapped domain does not lock itself out", async () => {
    // Sign-in refuses when the account's org differs from the org the address
    // resolves to. With no DB every account is synthesized, so a store that
    // re-derived the org from the domain would disagree with the policy's
    // explicit mapping on every single attempt — and refuse itself.
    vi.resetModules();
    delete process.env.DATABASE_URL;
    const { dbTenancyStore } = await import("./tenancy-store");
    const store = dbTenancyStore({
      allowedDomains: ["acme.com"],
      adminEmails: [],
      explicitOrgs: { "acme.com": "org_acme" },
    });
    expect((await store.getUserByEmail("dev@acme.com"))?.orgId).toBe("org_acme");
  });

  it("falls back to the legacy derivation for an address that may no longer sign in", async () => {
    // Freemail is newly refused at sign-in, but an already-issued session still
    // hits the jwt callback on every request. Returning null there would log out
    // everyone the new rule would have stopped — retroactively. The fallback
    // keeps them on exactly the org they had.
    const { store } = await load(false);
    expect((await store.getUserByEmail("someone@gmail.com"))?.orgId).toBe("org_gmail_com");
  });

  it("applies the policy's admin list rather than reading the environment", async () => {
    const { store } = await load(false);
    expect((await store.getUserByEmail("boss@codefox.ai"))?.role).toBe("admin");
  });
});

describe("dbTenancyStore — database backed", () => {
  it("returns null for an unknown address, so 'no account' stays distinguishable", async () => {
    const { store } = await load(true);
    expect(await store.getUserByEmail("nobody@codefox.ai")).toBeNull();
  });

  it("writes exactly the identity it was handed on insert", async () => {
    const { store, db } = await load(true);
    const user = await store.provision(
      provisionInput({ userId: "idn_from_service", orgId: "org_client", role: "admin" }),
    );
    expect(user).toMatchObject({ id: "idn_from_service", orgId: "org_client", role: "admin" });

    const [row] = await db!`select id, org_id, role from users where email = 'alice@codefox.ai'`;
    expect(row).toEqual({
      id: "idn_from_service",
      org_id: "org_client",
      role: "admin",
    });
    // The org row is created under the id it was given, not one derived from the
    // domain — otherwise the FK on users.org_id could not be satisfied.
    const [org] = await db!`select id, domain from organizations where id = 'org_client'`;
    expect(org).toEqual({
      id: "org_client",
      domain: "codefox.ai",
    });
  });

  it("updates org and role on a returning user (amendments G8)", async () => {
    const { store, db } = await load(true);
    await store.provision(provisionInput());
    // The org being moved to is a real tenant with its own domain — the shape a
    // console-driven move actually has.
    await db!`insert into organizations (id, domain, name) values ('org_moved', 'moved.test', 'Moved')`;
    await store.provision(provisionInput({ orgId: "org_moved", role: "admin", name: "Alice B" }));

    const [row] = await db!`select org_id, role, name from users where email = 'alice@codefox.ai'`;
    expect(row).toEqual({
      org_id: "org_moved",
      role: "admin",
      name: "Alice B",
    });
  });

  it("refuses to file a user under a tenant that does not match the org id it was given", async () => {
    // An org id that neither exists nor can be created — its domain is already
    // another tenant's — is a misconfiguration, not a merge. Refusing by name is
    // the loud outcome; the alternative is silently filing a client-org identity
    // into whichever tenant claimed the domain first.
    const { store } = await load(true);
    await store.provision(provisionInput());
    await expect(
      store.provision(provisionInput({ email: "bob@codefox.ai", orgId: "org_explicit_late" })),
    ).rejects.toThrow(/organization org_explicit_late does not exist and cannot be created/);
  });

  it("reports true from isSsoLinked — every row here was created by this SSO flow", async () => {
    // Arctic has no password or invite path, so there is no local account an
    // address could collide with. Answering false (or leaving it unimplemented
    // in a store the library reads as subject-aware) refuses every returning
    // user as an impostor claiming a taken address.
    const { store } = await load(true);
    expect(await store.isSsoLinked?.({
      id: "usr_1",
      email: "alice@codefox.ai",
      orgId: "org_codefox_ai",
      role: "member",
    })).toBe(true);
  });

  it("does not implement the subject lookups it has no column to answer from", async () => {
    // Stubbing `getUserBySsoSubject` to return null would flip the store to
    // subject-aware, and the shared sign-in then treats an email match as
    // evidence of nothing — refusing every existing user. Absent is the honest
    // answer and the only safe one until a sso_subject column exists.
    const { store } = await load(true);
    expect(store.getUserBySsoSubject).toBeUndefined();
    expect(store.linkSsoSubject).toBeUndefined();
  });

  it("implements revokeSessions as a no-op — stateless JWTs have no session row", async () => {
    const { store } = await load(true);
    await expect(store.revokeSessions?.("usr_1")).resolves.toBeUndefined();
  });
});

describe("upsertOrgAndUser — the legacy call shape is untouched", () => {
  it("still leaves org and role alone on conflict when no authority is supplied", async () => {
    const { tenancy, db } = await load(true);
    await tenancy.upsertOrgAndUser({ email: "carol@codefox.ai", name: "Carol", image: null });

    // Stand in for a row whose org/role were changed outside this code path.
    await db!`insert into organizations (id, domain, name) values ('org_set_elsewhere', 'elsewhere.test', 'Elsewhere')`;
    await db!`update users set org_id = 'org_set_elsewhere', role = 'admin' where email = 'carol@codefox.ai'`;

    await tenancy.upsertOrgAndUser({ email: "carol@codefox.ai", name: "Carol Renamed", image: null });

    const [row] = await db!`select org_id, role, name from users where email = 'carol@codefox.ai'`;
    expect(row).toEqual({
      org_id: "org_set_elsewhere",
      role: "admin",
      name: "Carol Renamed",
    });
  });

  it("mints an id and derives org and role when no authority is supplied", async () => {
    const { tenancy } = await load(true);
    const user = await tenancy.upsertOrgAndUser({ email: "boss@codefox.ai", name: "Boss", image: null });
    expect(user.orgId).toBe("org_codefox_ai");
    expect(user.role).toBe("admin");
    expect(user.id).toMatch(/^usr_[0-9a-f]{16}$/);
  });
});

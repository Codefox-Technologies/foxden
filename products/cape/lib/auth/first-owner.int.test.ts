import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Cape's first time should be like Fennec": no password at first boot. Whoever signs in with Codefox as
 * `SEED_OWNER_EMAIL` while Cape has no user becomes the admin, with the tenant, client and queue `/setup` used to make
 * (`@codefox/shared/auth/first-owner`). Against the real tables — and, in the `cape_app` run, with the runtime login's
 * own grants, since that is who the callback runs as.
 */
vi.hoisted(() => { process.env.SEED_OWNER_EMAIL = "Owner@Cape.test"; });
afterAll(() => { delete process.env.SEED_OWNER_EMAIL; });

const { db, sql } = await import("@/lib/db/client");
const { resetDb } = await import("@/lib/test/db");
const { env } = await import("@/lib/config/env");
const { bootstrapAdmin, needsSetup } = await import("./bootstrap");
const { findOrCreateSsoUser } = await import("./sso");

const signIn = (email: string, name: string | null = null) => findOrCreateSsoUser(db, { email, name });
const people = async () => (await sql<{ email: string; role: string }[]>`SELECT email, role FROM users ORDER BY email`).map(u => `${u.email}:${u.role}`);
const scope = async () => ({
  tenants: (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM tenants`)[0].n,
  clients: (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM clients`)[0].n,
  queues: (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM queues`)[0].n,
});

beforeEach(async () => { await resetDb(); });

describe("first boot through Codefox", () => {
  it("makes the owner the manager, with the tenant, client and default queue, and no password", async () => {
    const owner = await signIn(" OWNER@cape.test", "The Owner");
    expect(owner).toMatchObject({ email: "owner@cape.test", name: "The Owner", role: "admin", teamLead: false, passwordHash: null });
    expect(await needsSetup(db)).toBe(false);
    expect(await sql`SELECT name FROM tenants`).toEqual([{ name: env().ORG_NAME }]);
    expect(await scope()).toEqual({ tenants: 1, clients: 1, queues: 1 });
    // The second sign-in is the same admin, and makes no second tenant.
    expect(await signIn("owner@cape.test")).toMatchObject({ id: "id" in owner ? owner.id : "", role: "admin" });
    expect(await scope()).toEqual({ tenants: 1, clients: 1, queues: 1 });
  });

  it("refuses anybody else, makes nothing, and leaves first boot open for the owner", async () => {
    expect(await signIn("someone@cape.test", "Someone")).toEqual({ refuse: "setup_required" });
    expect(await people()).toEqual([]);
    expect(await scope()).toEqual({ tenants: 0, clients: 0, queues: 0 });
    expect(await needsSetup(db)).toBe(true);
    // The owner can still take it, and then the same person gets in as an agent.
    await signIn("owner@cape.test");
    expect(await signIn("someone@cape.test")).toMatchObject({ role: "member" });
    expect(await people()).toEqual(["owner@cape.test:admin", "someone@cape.test:member"]);
  });

  it("two first sign-ins at once make one manager and one tenant", async () => {
    const results = await Promise.all([signIn("owner@cape.test"), signIn("Owner@Cape.test"), signIn("owner@cape.test ")]);
    const ids = new Set(results.map(r => ("id" in r ? r.id : null)));
    expect(ids.size).toBe(1);
    expect(await people()).toEqual(["owner@cape.test:admin"]);
    expect(await scope()).toEqual({ tenants: 1, clients: 1, queues: 1 });
  });

  it("racing a password first boot, exactly one of them makes the manager", async () => {
    const [sso, password] = await Promise.allSettled([
      signIn("owner@cape.test"),
      bootstrapAdmin(db, { email: "founder@cape.test", name: "Founder", password: "correct-horse-battery" }),
    ]);
    const admins = (await people()).filter(p => p.endsWith(":admin"));
    expect(admins).toHaveLength(1);
    expect(await scope()).toEqual({ tenants: 1, clients: 1, queues: 1 });
    // Whichever lost: the password post as "Registration is closed", the sign-in as the ordinary agent it then is.
    if (admins[0] === "owner@cape.test:admin") expect(password.status).toBe("rejected");
    else expect(sso).toMatchObject({ status: "fulfilled", value: { email: "owner@cape.test", role: "member" } });
  });

  it("leaves an install that already has a manager exactly as it was", async () => {
    const founder = await bootstrapAdmin(db, { email: "founder@cape.test", name: "Founder", password: "correct-horse-battery" });
    const before = await scope();
    // The owner's address is an ordinary one now: an agent, never a second admin, and no second tenant.
    expect(await signIn("owner@cape.test")).toMatchObject({ role: "member" });
    expect(await signIn("founder@cape.test")).toMatchObject({ id: founder.id, role: "admin" });
    expect(await people()).toEqual(["founder@cape.test:admin", "owner@cape.test:member"]);
    expect(await scope()).toEqual(before);
  });
});

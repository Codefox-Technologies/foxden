import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A blank database and `/setup` must leave a whole install: without a tenant, every screen that asks `theTenant()` answers 409
 * `tenant_ambiguous`. The engine's boot heals one that has none, and never makes a second tenant.
 */
const auth = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined),
    set: (_name: string, value: string) => { auth.token = value; } }),
}));

const company = vi.hoisted(() => ({ profile: null as { country?: string } | null }));
vi.mock("@/lib/config/org", async original => ({ ...(await original<typeof import("@/lib/config/org")>()), workspaceProfileNow: async () => company.profile }));

process.env.SEED_OWNER_EMAIL = "founder@cape.test";
const { env } = await import("@/lib/config/env");
const { db, sql } = await import("@/lib/db/client");
const { resetDb } = await import("@/lib/test/db");
const { theTenant } = await import("@/lib/admin/http");
const { healFirstTenant } = await import("./first-tenant");
const setup = await import("@/app/api/auth/setup/route");
const routes = {
  queue: await import("@/app/api/admin/queue/route"),
  hours: await import("@/app/api/admin/hours/route"),
  "recording-policy": await import("@/app/api/admin/recording-policy/route"),
  "ai-policy": await import("@/app/api/admin/ai-policy/route"),
  calling: await import("@/app/api/admin/calling/route"),
  campaigns: await import("@/app/api/admin/campaigns/route"),
  lists: await import("@/app/api/admin/lists/route"),
  suppression: await import("@/app/api/admin/suppression/route"),
  "outcome-sets": await import("@/app/api/admin/outcome-sets/route"),
  destinations: await import("@/app/api/admin/destinations/route"),
  fennec: await import("@/app/api/admin/fennec/route"),
  "lead/callbacks": await import("@/app/api/lead/callbacks/route"),
};

const base = env().BASE_URL.replace(/\/$/, "");
const get = (path: string) => new Request(`${base}/api/admin/${path}`, { headers: { origin: base, "user-agent": "first-tenant-test" } });
const scope = async () => ({
  tenants: await sql<{ id: string; name: string }[]>`SELECT id, name FROM tenants`,
  clients: await sql<{ tenant_id: string; name: string }[]>`SELECT tenant_id, name FROM clients`,
  queues: await sql<{ tenant_id: string; is_default: boolean }[]>`SELECT tenant_id, is_default FROM queues`,
});
const admin = () => sql`INSERT INTO users (id, email, name, role) VALUES ('usr_firsttenantadm1', 'founder@cape.test', 'Founder', 'admin')`;

beforeEach(async () => { await resetDb(); auth.token = undefined; company.profile = null; });

describe("first boot", () => {
  it("a blank database and /setup leave one tenant, its client and queue, and every manager screen answers", async () => {
    const res = await setup.POST(new Request(`${base}/api/auth/setup`, { method: "POST", headers: { origin: base, "x-forwarded-for": "10.0.0.31" },
      body: new URLSearchParams({ email: "founder@cape.test", name: "Founder", password: "correct-horse-battery" }) }));
    expect(res.status).toBe(303);
    expect(auth.token).toBeTruthy();
    const { tenants, clients, queues } = await scope();
    expect(tenants).toEqual([{ id: expect.stringMatching(/^tnt_/), name: env().ORG_NAME }]);
    expect(clients).toEqual([{ tenant_id: tenants[0].id, name: env().ORG_NAME }]);
    expect(queues).toEqual([{ tenant_id: tenants[0].id, is_default: true }]);
    expect(await theTenant()).toBe(tenants[0].id);
    for (const [path, route] of Object.entries(routes)) {
      const answer = await route.GET(get(path));
      expect([path, answer.status]).toEqual([path, 200]);
    }
  });
});

describe("first boot through Foxden Admin", () => {
  it("keeps nobody Admin let in waiting for the owner: the whole install is made, with the owner to manage it", async () => {
    const { findOrCreateSsoUser } = await import("./sso");
    expect(await findOrCreateSsoUser(db, { email: "ruth@cape.test", name: "Ruth" })).toEqual({ refuse: "setup_required" });
    expect((await scope()).tenants).toEqual([]);
    expect(await findOrCreateSsoUser(db, { email: "ruth@cape.test", name: "Ruth", admitted: true })).toMatchObject({ name: "Ruth", role: "member" });
    const { tenants, clients, queues } = await scope();
    expect([tenants.length, clients.length, queues.length]).toEqual([1, 1, 1]);
    const people = () => sql<{ email: string; name: string; role: string }[]>`SELECT email, name, role FROM users ORDER BY email`;
    expect(await people()).toMatchObject([{ email: "founder@cape.test", name: "founder", role: "admin" }, { email: "ruth@cape.test", role: "member" }]);
    await findOrCreateSsoUser(db, { email: "founder@cape.test", name: "Olive Hart", admitted: true });
    expect(await people()).toMatchObject([{ name: "Olive Hart", role: "admin" }, { name: "Ruth" }]);
  });
});

describe("the country calls start with", () => {
  const firstManager = async () => {
    const { findOrCreateSsoUser } = await import("./sso");
    const { readCallingSettings } = await import("@/lib/admin/calling");
    await findOrCreateSsoUser(db, { email: "founder@cape.test", name: "Olive", admitted: true });
    const [{ id }] = (await scope()).tenants;
    return { settings: await readCallingSettings(db, id), rows: (await sql`SELECT 1 FROM outbound_settings`).length };
  };
  it("is the company's, as Foxden Admin holds it, with every other rule as a new install has it", async () => {
    const { DEFAULT_CALLING } = await import("@/lib/admin/calling");
    company.profile = { country: "GB" };
    expect(await firstManager()).toEqual({ settings: { ...DEFAULT_CALLING, countries: ["GB"], homeCountry: "GB" }, rows: 1 });
  });
  it("is left to be chosen where Admin holds none", async () => {
    company.profile = {};
    expect((await firstManager()).rows).toBe(0);
  });
});

describe("the engine's boot heal", () => {
  it("makes the tenant for an install with a manager and none", async () => {
    await admin();
    expect(await theTenant()).toBeInstanceOf(Response);
    expect(await healFirstTenant()).toBe(true);
    const { tenants, clients, queues } = await scope();
    expect([tenants.length, clients.length, queues.length]).toEqual([1, 1, 1]);
    expect(await theTenant()).toBe(tenants[0].id);
    expect(await healFirstTenant()).toBe(false);
    expect((await scope()).tenants).toEqual(tenants);
  });

  it("leaves an existing tenant alone, and does nothing before first boot", async () => {
    expect(await healFirstTenant()).toBe(false);
    expect((await scope()).tenants).toEqual([]);
    await admin();
    await sql`INSERT INTO tenants (id, name) VALUES ('tnt_alreadyhere0001', 'Already here')`;
    expect(await healFirstTenant()).toBe(false);
    const { tenants, clients } = await scope();
    expect(tenants).toEqual([{ id: "tnt_alreadyhere0001", name: "Already here" }]);
    expect(clients).toEqual([]);
  });

  it("racing /setup's provisioning, still one tenant", async () => {
    await admin();
    const { provisionFirstTenant } = await import("./first-tenant");
    await Promise.all([healFirstTenant(), db.transaction(tx => provisionFirstTenant(tx)), healFirstTenant()]);
    expect((await scope()).tenants).toHaveLength(1);
  });
});

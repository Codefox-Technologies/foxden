import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * An engine idle for want of a phone account still reads call lists.
 * Before, Settings → Lists sat on "Reading the file's header row…" for ever on such a box: only the full engine ran the
 * list pass. Here the real idle engine (`idleWithoutProvider`, as `main.ts` starts it) takes an uploaded list through
 * its header, the admin's mapping and the scrub to ready, and still exits once an account is saved. With Codefox Admin
 * managing people, it also brings each person's role to Admin's grant (the people fold), as the full engine does.
 */
const auth = vi.hoisted(() => ({ token: undefined as string | undefined, people: null as string | null,
  grants: vi.fn(async () => new Map<string, { role: string; grantedAt: string }>()) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined), set: () => {} }),
}));
// The witness session (`instanceIdentity`) is the process's for its whole life; the suite's fixed identity stands in for it.
vi.mock("@/lib/worker/instance", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/worker/instance")>(),
  instanceIdentity: async () => (await import("@/lib/test/worker")).testIdentity() }));
// Whether Admin manages people (the env's own rule, `peopleAdminUrl`), and the grants its access feed would hold.
vi.mock("@/lib/config/env", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/config/env")>(), peopleAdminUrl: () => auth.people }));
vi.mock("@/lib/access/feed", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/access/feed")>(), liveGrants: auth.grants }));

const { env } = await import("@/lib/config/env");
const { db } = await import("@/lib/db/client");
const { users } = await import("@/lib/db/schema/auth");
const { engineLeases } = await import("@/lib/db/schema/executor");
const { consentRecords } = await import("@/lib/db/schema/outbound");
const { lists } = await import("@/lib/db/schema/lists");
const { clients, tenants } = await import("@/lib/db/schema/scope");
const { resetDb } = await import("@/lib/test/db");
const { createSession } = await import("@/lib/auth/session");
const { idleWithoutProvider } = await import("./unconfigured");
const uploadRoute = await import("@/app/api/admin/lists/upload/route");
const mappingRoute = await import("@/app/api/admin/lists/[id]/mapping/route");
type ProviderConfig = import("@/lib/config/provider").ProviderConfig;

const e = env();
const base = e.BASE_URL.replace(/\/$/, "");
const ADMIN = "usr_adminxxxxxxxxxxx", T = "tnt_idle", C = "cli_idle";
const none: ProviderConfig = { source: "none", credentials: null, accountSid: null, generation: null };
let idle: Awaited<ReturnType<typeof idleWithoutProvider>> | null = null;

beforeEach(async () => {
  auth.people = null;
  auth.grants.mockClear();
  await resetDb();
  await db.insert(tenants).values({ id: T, name: "Fresh install" });
  await db.insert(clients).values({ id: C, tenantId: T, name: "Fresh install" });
  await db.insert(users).values({ id: ADMIN, email: "owner@cape.test", name: "Olu Owner", role: "admin" });
  auth.token = (await createSession(db, ADMIN, {})).token;
});
afterEach(async () => { await idle?.stop(); idle = null; });

async function stateOf(id: string, want: string, ms = 10_000): Promise<void> {
  const until = Date.now() + ms;
  for (;;) {
    const [l] = await db.select({ state: lists.state }).from(lists).where(eq(lists.id, id));
    if (l?.state === want) return;
    if (Date.now() > until) throw new Error(`list ${id} is ${l?.state}, never ${want}`);
    await new Promise(r => setTimeout(r, 100));
  }
}

describe("an engine with no phone account still reads call lists", () => {
  it("an uploaded list reaches its columns, then ready, with every row scrubbed; the engine still exits once an account is saved", async () => {
    const csv = "Name,Phone\r\nAnn Customer,082 123 4567\r\nBen Stranger,082 765 4321\r\n";
    const upload = await uploadRoute.POST(new Request(`${base}/api/admin/lists/upload`, { method: "POST", body: new Uint8Array(Buffer.from(csv)),
      headers: { origin: base, "x-cape-file-name": "leads.csv", "x-cape-list-name": "Leads" } }));
    expect(upload.status).toBe(201);
    const { id } = (await upload.json()).list as { id: string };
    // A service call needs a customer record: Ann has one, Ben none.
    await db.insert(consentRecords).values({ id: "cns_idlecustomer0001", tenantId: T, clientId: C, e164: "+27821234567", kind: "existing-customer",
      outcome: "given", source: "admin", reference: "ACC-1", recordedBy: ADMIN });

    let saved = false;
    idle = await idleWithoutProvider({ ...e, CAPE_ENGINE_PORT: 0, CAPE_ENGINE_SECRET: "test-secret" }, { pollMs: 200,
      load: async () => (saved ? { source: "db", credentials: { apiKey: "k", publicKey: "p", texmlAppId: "a", connectionId: "c" }, accountSid: "acct", generation: 1 } : none) });
    expect(await db.select({ state: engineLeases.state }).from(engineLeases)).toEqual([{ state: "active" }]);

    await stateOf(id, "mapping");
    const put = await mappingRoute.PUT(new Request(`${base}/api/admin/lists/${id}/mapping`, { method: "PUT", headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ purpose: "service", dedupe: "list", clientId: C, importCustomers: false, mapping: { name: 0, phones: [{ column: 1 }] } }) }),
    { params: Promise.resolve({ id }) });
    expect(put.status).toBe(200);
    await stateOf(id, "ready");
    const [l] = await db.select().from(lists).where(eq(lists.id, id));
    expect({ total: l.rowsTotal, accepted: l.rowsAccepted, rejected: l.rowsRejected }).toEqual({ total: 2, accepted: 1, rejected: 1 });

    saved = true;
    expect(await idle.done).toBe("provider_saved");
  });
});

describe("with Codefox Admin managing people, the idle engine folds Admin's grants in", () => {
  const AGENT = "usr_agentxxxxxxxxxxx";
  beforeEach(async () => {
    await db.insert(users).values({ id: AGENT, email: "agent@cape.test", name: "Aga Agent", role: "member" });
    auth.grants.mockImplementation(async () => new Map([[AGENT, { role: "lead", grantedAt: "2026-11-17T08:00:00Z" }]]));
  });
  const engine = () => idleWithoutProvider({ ...e, CAPE_ENGINE_PORT: 0, CAPE_ENGINE_SECRET: "test-secret" }, { load: async () => none });

  it("the Owner makes an agent a team lead in Admin: Settings → People shows it without waiting for her to sign in", async () => {
    auth.people = "https://admin.example.com/people";
    idle = await engine();
    const until = Date.now() + 10_000;
    for (;;) {
      const [u] = await db.select({ role: users.role, teamLead: users.teamLead }).from(users).where(eq(users.id, AGENT));
      if (u.teamLead) { expect(u).toEqual({ role: "member", teamLead: true }); break; }
      if (Date.now() > until) throw new Error("the idle engine never folded Admin's grant in");
      await new Promise(r => setTimeout(r, 100));
    }
  });

  it("24 Nov 2026: it projects Reports, so a fresh install's Reports is not behind before a phone account", async () => {
    const { projectorState } = await import("@/lib/reports/project");
    idle = await engine();
    await idle.stop(); // its executor stops: the event every fresh install logs on its first restart
    idle = await engine();
    const until = Date.now() + 10_000;
    for (;;) {
      const state = await projectorState();
      if (state.head > 0 && state.through === state.head) { expect(state.lagMs).toBe(0); break; }
      if (Date.now() > until) throw new Error(`the idle engine never projected: through ${state.through}, head ${state.head}`);
      await new Promise(r => setTimeout(r, 100));
    }
  });

  it("while Cape manages its own people, nothing is folded", async () => {
    idle = await engine();
    await new Promise(r => setTimeout(r, 500));
    expect(auth.grants).not.toHaveBeenCalled();
    expect(await db.select({ teamLead: users.teamLead }).from(users).where(eq(users.id, AGENT))).toEqual([{ teamLead: false }]);
  });
});

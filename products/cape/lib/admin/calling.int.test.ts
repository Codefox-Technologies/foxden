import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Plan 03 P3: Settings → Calling's API, as Next calls it, on an instance that ALLOWS D9 (Codefox's own: this file sets
 * `CAPE_OWN_B2B_SALES=allowed` before the env is read; `app/api/voice/telnyx/admission.int.test.ts` runs without it,
 * as every customer instance does). Admin only; every change is in the access log.
 */
const auth = vi.hoisted(() => {
  const kept = process.env.CAPE_OWN_B2B_SALES;
  process.env.CAPE_OWN_B2B_SALES = "allowed";
  return { token: undefined as string | undefined, kept };
});
// The env is a process's: put it back for whichever file this worker runs next.
afterAll(() => { if (auth.kept === undefined) delete process.env.CAPE_OWN_B2B_SALES; else process.env.CAPE_OWN_B2B_SALES = auth.kept; });
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined), set: () => {} }),
}));

const { env } = await import("@/lib/config/env");
const { db } = await import("@/lib/db/client");
const schema = await import("@/lib/db/schema");
const outbound = await import("@/lib/db/schema/outbound");
const { createSession } = await import("@/lib/auth/session");
const { callFixture } = await import("@/lib/test/calls");
const callingRoute = await import("@/app/api/admin/calling/route");

const base = env().BASE_URL.replace(/\/$/, "");
function request(method: string, body?: unknown, headers: Record<string, string> = {}) {
  return new Request(`${base}/api/admin/calling`, { method, headers: { origin: base, "content-type": "application/json", "user-agent": "calling-test", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body) });
}
async function signIn(userId: string | null) { auth.token = userId ? (await createSession(db, userId, {})).token : undefined; }
const admin = "usr_adminxxxxxxxxxxx", lead = "usr_leadxxxxxxxxxxxx", agent = "usr_agentxxxxxxxxxxx";

beforeEach(async () => {
  await callFixture();
  await db.insert(schema.users).values([{ id: admin, email: "admin@cape.test", name: "Ada Admin", role: "admin" },
    { id: lead, email: "lead@cape.test", name: "Lee Lead", role: "member", teamLead: true }, { id: agent, email: "agent@cape.test", name: "Aga Agent", role: "member" }]);
  auth.token = undefined;
});

describe("Settings → Calling", () => {
  it("is the manager's: 401 signed out, 403 for agents and leads, and a cross-origin write is refused", async () => {
    await signIn(null);
    expect((await callingRoute.GET(request("GET"))).status).toBe(401);
    for (const who of [agent, lead]) {
      await signIn(who);
      expect((await callingRoute.GET(request("GET"))).status).toBe(403);
      expect((await callingRoute.PUT(request("PUT", { countries: ["ZA"] }))).status).toBe(403);
      expect((await callingRoute.POST(request("POST", { action: "own-sales", state: "on", reason: "x" }))).status).toBe(403);
    }
    await signIn(admin);
    expect((await callingRoute.PUT(request("PUT", { countries: ["ZA"] }, { origin: "https://evil.test" }))).status).toBe(403);
  });

  it("reads the defaults, the read-only SA window and its holidays; saves countries, line and purposes", async () => {
    await signIn(admin);
    const page = await (await callingRoute.GET(request("GET"))).json();
    expect(page).toMatchObject({ settings: { countries: ["ZA"], defaultNumberId: null, purposes: { agent: ["reply", "service"], lead: ["reply", "service"] }, maxCallMinutes: 60,
      specialRateNumbers: false },
      lines: [{ id: "num_calls" }], clients: [{ id: "cli_calls", name: "Calls client" }],
      salesWindow: { profile: "za-cpa-2011", timeZone: "Africa/Johannesburg", lastCallMinutes: 5 },
      ownSales: { allowed: true, setting: null }, consent: [] });
    expect(page.salesWindow.weekly).toEqual([1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "20:00" })).concat([{ day: 6, open: "09:00", close: "13:00" }]));
    expect(page.salesWindow.holidays.length).toBeGreaterThan(0);
    expect(page.status.home).toEqual({ country: "ZA", chosen: false });
    const saved = await callingRoute.PUT(request("PUT", { countries: ["ZA", "GB", "ZA"], defaultNumberId: "num_calls", purposes: { agent: ["sales", "reply"], lead: ["reply", "service", "sales"] } }));
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ settings: { countries: ["ZA", "GB"], defaultNumberId: "num_calls", purposes: { agent: ["reply", "sales"], lead: ["reply", "service", "sales"] },
      maxCallMinutes: 60, specialRateNumbers: false, outcomeSetId: null, homeCountry: "ZA" } });
    // Refused: an unknown country, no country at all, a purpose nobody can be given, a line not this instance's.
    for (const body of [{ countries: ["XX"] }, { countries: [] }, { purposes: { agent: ["consent-request"], lead: [] } }, { homeCountry: "XX" }, { homeCountry: "gb" }])
      expect((await callingRoute.PUT(request("PUT", body))).status).toBe(400);
    const badLine = await callingRoute.PUT(request("PUT", { defaultNumberId: "num_other" }));
    expect(badLine.status).toBe(400);
    expect(await badLine.json()).toMatchObject({ issues: [{ path: "defaultNumberId" }] });
    // 0100: the home country, any country the numbering plan knows.
    const home = await callingRoute.PUT(request("PUT", { homeCountry: "GB" }));
    expect((await home.json()).settings).toMatchObject({ homeCountry: "GB", countries: ["ZA", "GB"] });
    expect((await (await callingRoute.GET(request("GET"))).json()).status.home).toEqual({ country: "GB", chosen: true });
    const log = await db.select().from(schema.accessLog).where(eq(schema.accessLog.action, "admin.calling.update"));
    expect(log).toHaveLength(2);
    expect(log[0]).toMatchObject({ userId: admin, subject: "tenant:tnt_calls", userAgent: "calling-test" });
  });

  it("D9: switching on needs a reason; each switch is one append-only row with its access-log row; the latest is the setting", async () => {
    await signIn(admin);
    expect((await callingRoute.POST(request("POST", { action: "own-sales", state: "on", reason: "  " }))).status).toBe(400);
    // Review I2: "on" names the one client it covers — required, and it must be this tenant's.
    const noClient = await callingRoute.POST(request("POST", { action: "own-sales", state: "on", reason: "Codefox's own B2B prospecting (Bastian)" }));
    expect(noClient.status).toBe(400);
    expect(await noClient.json()).toMatchObject({ issues: [{ path: "clientId" }] });
    expect((await callingRoute.POST(request("POST", { action: "own-sales", state: "on", reason: "x", clientId: "cli_nobody" }))).status).toBe(400);
    const on = await callingRoute.POST(request("POST", { action: "own-sales", state: "on", reason: "Codefox's own B2B prospecting (Bastian)", clientId: "cli_calls" }));
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({ changed: true, setting: { state: "on", reason: "Codefox's own B2B prospecting (Bastian)", setBy: "Ada Admin",
      clientId: "cli_calls", clientName: "Calls client" } });
    // Already on: nothing written.
    expect(await (await callingRoute.POST(request("POST", { action: "own-sales", state: "on", reason: "again", clientId: "cli_calls" }))).json()).toMatchObject({ changed: false });
    expect(await (await callingRoute.POST(request("POST", { action: "own-sales", state: "off", reason: "Pausing outbound" }))).json())
      .toMatchObject({ changed: true, setting: { state: "off", reason: "Pausing outbound" } });
    expect((await db.select().from(outbound.admissionOverrides)).map(r => r.state).sort()).toEqual(["off", "on"]);
    expect((await (await callingRoute.GET(request("GET"))).json()).ownSales).toMatchObject({ allowed: true, setting: { state: "off" } });
    const log = await db.select().from(schema.accessLog).where(eq(schema.accessLog.action, "admin.calling.own_sales"));
    expect(log.map(r => r.detail)).toEqual(expect.arrayContaining([expect.objectContaining({ state: "on", allowed: true, clientId: "cli_calls" }), expect.objectContaining({ state: "off" })]));
    expect(log).toHaveLength(2);
  });

  it("M2: an 'on' that has lapsed reads as expired, and can be switched on again", async () => {
    await signIn(admin);
    await db.insert(outbound.admissionOverrides).values({ id: "aov_lapsedxxxxxxxxxx", tenantId: "tnt_calls", kind: "own-b2b-sales", state: "on", reason: "trial",
      setBy: admin, clientId: "cli_calls", expiresAt: new Date(Date.now() - 1000) });
    expect((await (await callingRoute.GET(request("GET"))).json()).ownSales.setting).toMatchObject({ state: "expired", clientId: "cli_calls" });
    expect(await (await callingRoute.POST(request("POST", { action: "own-sales", state: "on", reason: "again", clientId: "cli_calls" }))).json())
      .toMatchObject({ changed: true, setting: { state: "on" } });
  });

  it("M4: reading the page (with the consent ledger) is access-logged", async () => {
    await signIn(admin);
    await callingRoute.GET(request("GET"));
    expect(await db.select().from(schema.accessLog).where(eq(schema.accessLog.action, "admin.calling.view"))).toEqual([
      expect.objectContaining({ userId: admin, subject: "tenant:tnt_calls" })]);
  });

  it("I3: the page says when next year's public holidays aren't loaded", async () => {
    await signIn(admin);
    const page = await (await callingRoute.GET(request("GET"))).json();
    expect(page.salesWindow.nextYear).toEqual({ year: new Date().getFullYear() + 1, loaded: new Date().getFullYear() + 1 <= 2027 });
  });

  it("records an existing customer with its reference, for the client it belongs to; the ledger lists it", async () => {
    await signIn(admin);
    expect((await callingRoute.POST(request("POST", { action: "existing-customer", number: "hello", reference: "ACC-1" }))).status).toBe(400);
    expect((await callingRoute.POST(request("POST", { action: "existing-customer", number: "082 123 4567", reference: "" }))).status).toBe(400);
    const added = await callingRoute.POST(request("POST", { action: "existing-customer", number: "082 123 4567", reference: "ACC-1001" }));
    expect(added.status).toBe(201);
    expect(await added.json()).toMatchObject({ entry: { number: "+27 82 123 4567", client: "Calls client", kind: "existing-customer", outcome: "given", source: "admin",
      reference: "ACC-1001", recordedBy: "Ada Admin" } });
    // With a second client the admin must say whose customer it is.
    await db.insert(schema.clients).values({ id: "cli_other", tenantId: "tnt_calls", name: "Other client" });
    const ambiguous = await callingRoute.POST(request("POST", { action: "existing-customer", number: "082 123 4568", reference: "ACC-2" }));
    expect(ambiguous.status).toBe(400);
    expect(await ambiguous.json()).toMatchObject({ issues: [{ path: "clientId" }] });
    expect((await callingRoute.POST(request("POST", { action: "existing-customer", number: "082 123 4568", reference: "ACC-2", clientId: "cli_other" }))).status).toBe(201);
    const page = await (await callingRoute.GET(request("GET"))).json();
    expect(page.consent.map((c: { reference: string; client: string }) => [c.reference, c.client])).toEqual([["ACC-2", "Other client"], ["ACC-1001", "Calls client"]]);
    expect(await db.select().from(schema.accessLog).where(eq(schema.accessLog.action, "admin.consent.add"))).toHaveLength(2);
  });
});

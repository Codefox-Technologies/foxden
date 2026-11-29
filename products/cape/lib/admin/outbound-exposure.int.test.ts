import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Robust sweep (migration 0081), red-first: production's first real outbound calls were refused "Not enough
 * of today's call budget" — a UK mobile set aside a 2 h call at a premium prefix's 1.0479/min (about USD 128) against a
 * provider-account cap of USD 25 hard-coded in the ledger and editable nowhere, on a Twilio instance whose Settings → Calling
 * quoted "Telnyx's published price", with `CAPE_OUTBOUND` unset and nothing pointing at it. On the Twilio test world
 * (`lib/test/calls.ts`: one ZA line, the test rates of `lib/test/db.ts`).
 */
const auth = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined), set: () => {} }),
}));

const { env } = await import("@/lib/config/env");
const { db, sql } = await import("@/lib/db/client");
const schema = await import("@/lib/db/schema");
const { createSession } = await import("@/lib/auth/session");
const { callFixture } = await import("@/lib/test/calls");
const callingRoute = await import("@/app/api/admin/calling/route");
const statusRoute = await import("@/app/api/admin/calling/status/route");
const { providerScopes } = await import("@/lib/executor/reservations");
const { outboundStatus, readCalling, setProfileBounds, setProviderCap } = await import("@/lib/admin/calling");
const { readProfileBounds, DEFAULT_TELNYX_OUTBOUND_PROFILE } = await import("@/lib/outbound/provider-profile");
const { outboundQuote, OUTBOUND_RING_SECONDS } = await import("@/lib/engine/outbound");
const { prefixRate, ratesFor } = await import("@/lib/outbound/billing");

const base = env().BASE_URL.replace(/\/$/, "");
function request(method: string, body?: unknown, path = "/api/admin/calling") {
  return new Request(`${base}${path}`, { method, headers: { origin: base, "content-type": "application/json", "user-agent": "exposure-test" },
    body: body === undefined ? undefined : JSON.stringify(body) });
}
async function signIn(userId: string | null) { auth.token = userId ? (await createSession(db, userId, {})).token : undefined; }
const admin = "usr_adminxxxxxxxxxxx", agent = "usr_agentxxxxxxxxxxx";
const T = "tnt_calls";

/** Twilio's UK price list, as its Pricing API lists it: geographic, mobile, and a premium range. */
async function ukPriceList() {
  for (const [prefix, usd, name] of [["44", 0.014, "United Kingdom"], ["447", 0.04, "United Kingdom - Mobile"], ["4490", 1.0479, "United Kingdom - Premium"]] as const)
    await sql`INSERT INTO call_rate_prefixes (driver, country, destination_prefix, origination, usd_per_min, friendly_name, source, source_url)
      VALUES ('twilio', 'GB', ${prefix}, '{}', ${usd}, ${`Programmable Outbound Minute - ${name}`}, 'looked-up', 'https://pricing.twilio.com/v2/Voice/Countries/GB')`;
}

beforeEach(async () => {
  await callFixture();
  await db.insert(schema.users).values([{ id: admin, email: "admin@cape.test", name: "Ada Admin", role: "admin" },
    { id: agent, email: "agent@cape.test", name: "Aga Agent", role: "member" }]);
  auth.token = undefined;
});

describe("the number's own price, not the dearest of its country", () => {
  it("a UK mobile is priced at the mobile entry of Twilio's list, a landline at the geographic one — never at the premium prefix", async () => {
    await ukPriceList();
    expect(await prefixRate(db, "twilio", "GB", "+447400123456", "+27100000001")).toMatchObject({ usdPerMin: 0.04, source: "looked-up",
      note: "United Kingdom - Mobile (+447)" });
    expect(await prefixRate(db, "twilio", "GB", "+442071234567", "+27100000001")).toMatchObject({ usdPerMin: 0.014, note: "United Kingdom (+44)" });
    // An hour's call to a UK mobile sets aside about USD 3, where the dearest prefix set aside USD 128 for 2 h.
    const quote = await outboundQuote(db, { country: "GB", kind: "mobile" }, "*", OUTBOUND_RING_SECONDS, 3600, { to: "+447400123456", from: "+27100000001" });
    expect(quote.lines.find(l => l.charge === "termination")).toMatchObject({ usdPerMin: 0.04, billedMinutes: 61, source: "looked-up" });
    expect(quote.usd).toBeLessThan(5);
  });

  it("an entry for the calling line's own prefixes comes first (Twilio's 'From Twilio-za'); a number no entry matches is priced at the dearest that applies", async () => {
    await sql`INSERT INTO call_rate_prefixes (driver, country, destination_prefix, origination, usd_per_min, friendly_name, source) VALUES
      ('twilio', 'ZA', '27', '{}', 0.4725, 'South Africa', 'looked-up'),
      ('twilio', 'ZA', '2782', '{}', 0.3749, 'South Africa - Mobile', 'looked-up'),
      ('twilio', 'ZA', '27', '{2710}', 0.0499, 'South Africa - Mobile - From Twilio-za', 'looked-up')`;
    expect(await prefixRate(db, "twilio", "ZA", "+27821234567", "+27100000001")).toMatchObject({ usdPerMin: 0.0499 });
    expect(await prefixRate(db, "twilio", "ZA", "+27821234567", "+14125550123")).toMatchObject({ usdPerMin: 0.3749 });
    expect(await prefixRate(db, "twilio", "ZA", "+27215550100", "+14125550123")).toMatchObject({ usdPerMin: 0.4725 });
    await sql`DELETE FROM call_rate_prefixes WHERE destination_prefix = '27'`;
    expect(await prefixRate(db, "twilio", "ZA", "+27215550100", "+14125550123")).toMatchObject({ usdPerMin: 0.3749, note: expect.stringMatching(/no prefix matched/) });
    expect(await prefixRate(db, "twilio", "FR", "+33612345678", null)).toBeNull();
  });

  it("a bill still only raises it: a billed rate dearer than the list's is the rate", async () => {
    await ukPriceList();
    await sql`INSERT INTO call_rates (driver, country, number_kind, origin, component, usd_per_min, source, note)
      VALUES ('twilio', 'GB', 'mobile', '*', 'termination', 0.09, 'billed', 'a bill')`;
    expect((await ratesFor(db, "twilio", "GB", "mobile", "*", { to: "+447400123456", from: null })).termination).toMatchObject({ usdPerMin: 0.09, source: "billed" });
    expect((await ratesFor(db, "twilio", "GB", "landline", "*", { to: "+442071234567", from: null })).termination).toMatchObject({ usdPerMin: 0.014 });
  });
});

describe("the provider account's daily cap and the longest call are admin settings", () => {
  it("a manager sets the provider cap: validated, written as the ledger's row, access-logged — an agent can't", async () => {
    await signIn(agent);
    expect((await callingRoute.POST(request("POST", { action: "provider-cap", usdPerDay: 200 }))).status).toBe(403);
    await signIn(admin);
    for (const usdPerDay of [0, 100_001, 12.345, "100"]) {
      const r = await callingRoute.POST(request("POST", { action: "provider-cap", usdPerDay }));
      expect(r.status, String(usdPerDay)).toBe(400);
      expect(await r.json()).toMatchObject({ issues: [{ path: "usdPerDay" }] });
    }
    const saved = await callingRoute.POST(request("POST", { action: "provider-cap", usdPerDay: 250 }));
    expect(await saved.json()).toEqual({ providerCap: { usdPerDay: 250 } });
    const key = providerScopes().account;
    expect(await sql`SELECT cap::float8 AS cap FROM reservation_scopes WHERE class = 'spend' AND scope_key = ${key}`).toEqual([{ cap: 250 }]);
    await setProviderCap({ userId: admin, req: request("POST") }, { usdPerDay: 80 });
    const log = await db.select().from(schema.accessLog).where(eq(schema.accessLog.action, "admin.calling.provider_cap"));
    expect(log.map(l => l.detail)).toEqual([{ before: 100, after: 250, defaulted: true }, { before: 250, after: 80, defaulted: false }]);
    expect((await readCalling(T)).budget.providerCap).toMatchObject({ usdPerDay: 80, default: 100 });
  });

  it("0099: a manager sets the Telnyx outbound profile's bounds: validated, saved for the install, access-logged; an agent can't", async () => {
    const bounds = { countries: ["KE", "UG"], concurrentCalls: 8, dailySpendLimitUsd: 60, maxDestinationRate: 0.25 };
    await signIn(agent);
    expect((await callingRoute.POST(request("POST", { action: "provider-profile", ...bounds }))).status).toBe(403);
    await signIn(admin);
    expect(await readProfileBounds(db)).toEqual(DEFAULT_TELNYX_OUTBOUND_PROFILE);
    for (const [path, bad] of [["countries", { countries: [] }], ["countries.0", { countries: ["XX"] }], ["countries.0", { countries: ["ke"] }],
      ["concurrentCalls", { concurrentCalls: 0 }], ["concurrentCalls", { concurrentCalls: 2.5 }], ["concurrentCalls", { concurrentCalls: 101 }],
      ["dailySpendLimitUsd", { dailySpendLimitUsd: 0 }], ["dailySpendLimitUsd", { dailySpendLimitUsd: 10_001 }], ["maxDestinationRate", { maxDestinationRate: 6 }]] as const) {
      const r = await callingRoute.POST(request("POST", { action: "provider-profile", ...bounds, ...bad }));
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(((await r.json()).issues as { path: string }[]).map(i => i.path), JSON.stringify(bad)).toContain(path);
    }
    const saved = await callingRoute.POST(request("POST", { action: "provider-profile", ...bounds, countries: ["KE", "UG", "KE"] }));
    expect(await saved.json()).toEqual({ providerProfile: { bounds } });
    expect(await readProfileBounds(db)).toEqual(bounds);
    await setProfileBounds({ userId: admin, req: request("POST") }, { ...bounds, concurrentCalls: 4 });
    const log = await db.select().from(schema.accessLog).where(eq(schema.accessLog.action, "admin.calling.provider_profile"));
    expect(log.map(l => l.detail)).toEqual([{ before: null, after: bounds, defaulted: true }, { before: bounds, after: { ...bounds, concurrentCalls: 4 }, defaulted: false }]);
    // This test world is Twilio: no outbound profile there, so the page offers none and the ledger's profile row is not capped by it.
    expect((await readCalling(T)).providerProfile).toBeNull();
    expect(await sql`SELECT cap FROM reservation_scopes WHERE class = 'leg-concurrency' AND scope_key = ${providerScopes().profile}`).toEqual([]);
  });

  it("the longest call: saved and validated in Settings → Calling, and what a typical call sets aside follows it", async () => {
    await signIn(admin);
    for (const maxCallMinutes of [4, 241, 30.5])
      expect((await callingRoute.PUT(request("PUT", { maxCallMinutes }))).status, String(maxCallMinutes)).toBe(400);
    const before = (await readCalling(T)).budget;
    expect(before.longestCallMinutes).toBe(60);
    const saved = await callingRoute.PUT(request("PUT", { maxCallMinutes: 30, specialRateNumbers: true }));
    expect((await saved.json()).settings).toMatchObject({ maxCallMinutes: 30, specialRateNumbers: true });
    const after = (await readCalling(T)).budget;
    expect(after.longestCallMinutes).toBe(30);
    expect(after.examples[0].usd!).toBeLessThan(before.examples[0].usd!);
  });
});

describe("what Settings → Calling and Setup show", () => {
  it("a typical call to each allowed country, from the default line, at this driver's prices — and a country with no price yet says so", async () => {
    await ukPriceList();
    await sql`INSERT INTO outbound_settings (tenant_id, countries, purposes) VALUES (${T}, '["ZA", "GB", "FR"]'::jsonb,
      '{"agent": ["reply", "service"], "lead": ["reply", "service"]}'::jsonb)`;
    await sql`DELETE FROM call_rates WHERE driver = 'twilio' AND component = 'termination' AND country = '*'`;
    await sql`INSERT INTO call_rates (driver, country, number_kind, origin, component, usd_per_min, source, note)
      VALUES ('twilio', 'ZA', '*', '*', 'termination', 0.05, 'test', 'test world')`;
    const page = await readCalling(T);
    expect(page.driver).toBe("twilio");
    expect(page.providerCountries).toBeNull();
    expect(page.budget.examples.map(e => [e.country, e.origin, e.rateSource, e.note])).toEqual([
      ["ZA", "local", "test", null], ["GB", "*", "looked-up", "United Kingdom - Mobile (+447)"], ["FR", "*", null, null]]);
    expect(page.budget.examples[2].usd).toBeNull();
    expect(page.status.budget).toMatchObject({ ok: false, unpriced: ["FR"], tooDear: [] });
  });

  it("every layer, with the engine's own switch: off says the line; on and ready says so; an engine that doesn't answer is 'can't tell'", async () => {
    await sql`INSERT INTO calendars (id, tenant_id, name, time_zone, weekly) VALUES ('cal_x', ${T}, 'Calls', 'Africa/Johannesburg',
      '[{"day": 1, "open": "08:00", "close": "17:00"}]'::jsonb)`;
    const off = await outboundStatus(db, T, { on: false, placesOutbound: true, ownB2bSales: false });
    expect(off).toMatchObject({ ready: false, server: { ok: false, on: false, envLine: "CAPE_OUTBOUND=on" }, hours: { ok: true, state: "set" },
      destinations: { ok: true, countries: ["ZA"] }, line: { ok: true, lines: 1 }, budget: { ok: true } });
    expect(await outboundStatus(db, T, { on: true, placesOutbound: true, ownB2bSales: false })).toMatchObject({ ready: true });
    expect(await outboundStatus(db, T, null)).toMatchObject({ ready: false, server: { ok: null, on: null } });
    // A cap below what one call sets aside: the budget layer refuses, naming the country.
    await setProviderCap({ userId: admin, req: request("POST") }, { usdPerDay: 1 });
    expect((await outboundStatus(db, T, { on: true, placesOutbound: true, ownB2bSales: false })).budget).toMatchObject({ ok: false, tooDear: ["ZA"],
      smallestCapUsd: 1 });
    // Setup's read: admin only, no consent ledger, no access-log row.
    await signIn(agent);
    expect((await statusRoute.GET(request("GET", undefined, "/api/admin/calling/status"))).status).toBe(403);
    await signIn(admin);
    const r = await statusRoute.GET(request("GET", undefined, "/api/admin/calling/status"));
    expect(r.status).toBe(200);
    // No engine answers in this test process: the switch is "can't tell", never guessed.
    expect((await r.json()).status).toMatchObject({ ready: false, server: { on: null } });
    expect(await db.select().from(schema.accessLog).where(eq(schema.accessLog.action, "admin.calling.view"))).toEqual([]);
  });

  /**
   * Production allowed ZA and GB while the Twilio account's geo permissions blocked South Africa, and every
   * +27 call failed with nothing saying why. The engine's reading (`/outbound-status`'s `countries`) is a layer of its own.
   */
  it("the provider's own countries: a country Twilio blocks keeps the install from ready, named; one Cape couldn't read is said, and doesn't", async () => {
    await sql`INSERT INTO calendars (id, tenant_id, name, time_zone, weekly) VALUES ('cal_x', ${T}, 'Calls', 'Africa/Johannesburg',
      '[{"day": 1, "open": "08:00", "close": "17:00"}]'::jsonb)`;
    await sql`INSERT INTO outbound_settings (tenant_id, countries) VALUES (${T}, '["ZA", "GB"]'::jsonb)`;
    await ukPriceList();
    const at = "2026-10-20T12:00:00.000Z", on = { on: true, placesOutbound: true, ownB2bSales: false };
    const read = (za: "allowed" | "blocked" | "unknown", why: string | null = null) =>
      ({ ...on, countries: { ZA: { state: za, why, checkedAt: at }, GB: { state: "allowed" as const, why: null, checkedAt: at } } });
    expect(await outboundStatus(db, T, read("blocked"))).toMatchObject({ ready: false,
      provider: { driver: "twilio", ok: false, blocked: ["ZA"], unchecked: [], why: null, carried: null } });
    expect(await outboundStatus(db, T, read("allowed"))).toMatchObject({ ready: true, provider: { ok: true, blocked: [], unchecked: [] } });
    // Couldn't check: said, and never a reason to call the install not ready (nor a dial refused).
    expect(await outboundStatus(db, T, read("unknown", "Twilio refused the server’s API key for them"))).toMatchObject({ ready: true,
      provider: { ok: null, unchecked: ["ZA"], why: "Twilio refused the server’s API key for them" } });
    expect((await outboundStatus(db, T, on)).provider).toMatchObject({ ok: null, unchecked: ["ZA", "GB"], why: null });
    expect((await outboundStatus(db, T, null)).provider).toMatchObject({ ok: null, unchecked: ["ZA", "GB"], why: "the engine isn’t answering" });
    // Settings → Calling reads the same layer (its country list marks ZA from it).
    expect((await readCalling(T, db, read("blocked"))).status.provider).toMatchObject({ ok: false, blocked: ["ZA"] });
  });
});

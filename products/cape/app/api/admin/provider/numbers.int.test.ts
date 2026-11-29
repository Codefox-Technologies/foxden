import { createPrivateKey, createPublicKey } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Stage 6 B3: numbers in Settings → Provider against a fake Telnyx account —
 * attach (read back, "move it" for a number on another connection), and buy
 * (search with costs, typed confirmation, the background poll to active,
 * requirements needed or failed; ZA never ordered here). The account is the
 * one saved in Settings → Provider (no TELNYX_* in the environment).
 */
const hoisted = await vi.hoisted(async () => {
  const keep: Record<string, string | undefined> = {};
  for (const name of ["TELNYX_API_KEY", "TELNYX_PUBLIC_KEY", "TELNYX_TEXML_APP_ID", "TELNYX_CONNECTION_ID", "TELNYX_ACCOUNT_SID", "CAPE_VOICE_DRIVER", "CAPE_TELNYX_API_BASE"]) {
    keep[name] = process.env[name];
    delete process.env[name];
  }
  process.env.CAPE_VOICE_DRIVER = "telnyx";
  const { startTelnyxAccount } = await import("@/lib/test/telnyx-account");
  const account = await startTelnyxAccount(process.env.BASE_URL!);
  process.env.CAPE_TELNYX_API_BASE = account.url;
  return { keep, account };
});
const auth = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined), set: () => {} }),
}));

const { env } = await import("@/lib/config/env");
const { db, sql } = await import("@/lib/db/client");
const schema = await import("@/lib/db/schema");
const { createSession } = await import("@/lib/auth/session");
const { hashPassword } = await import("@codefox/shared/auth/password.ts");
const { resetDb } = await import("@/lib/test/db");
const { ACCOUNT_FAKE } = await import("@/lib/test/telnyx-account");
const { providerBox } = await import("@/lib/config/provider");
const { numberOrderPass, setupApi } = await import("@/lib/provider");
const { pollNumberOrders } = await import("@/lib/provider/telnyx/orders");
const numbersRoute = await import("./numbers/route");
const attachRoute = await import("./numbers/attach/route");
const searchRoute = await import("./numbers/search/route");
const ordersRoute = await import("./orders/route");

const account = hoisted.account;
afterAll(async () => {
  await account.close();
  for (const [k, v] of Object.entries(hoisted.keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const base = env().BASE_URL;
const request = (method: string, url: string, body?: unknown) => new Request(`${base}${url}`, { method,
  headers: { origin: base, "content-type": "application/json", "user-agent": "numbers-test" }, body: body === undefined ? undefined : JSON.stringify(body) });
const PASSWORD = "correct horse battery staple";
const ADMIN = "usr_numbersadminxxx";
const publicKey = Buffer.from(createPublicKey(createPrivateKey(process.env.CAPE_TEST_TELNYX_PRIVATE_KEY!)).export({ format: "jwk" }).x!, "base64url").toString("base64");
const attach = (body: Record<string, unknown>) => attachRoute.POST(request("POST", "/api/admin/provider/numbers/attach", body));
const order = (patch: Record<string, unknown> = {}) => ordersRoute.POST(request("POST", "/api/admin/provider/orders", { e164: "+14125550199", country: "US",
  confirm: "+1 412 555 0199", upfrontCost: "1.00", monthlyCost: "1.00", currency: "USD", ...patch }));
const capeRows = () => db.select({ e164: schema.numbers.e164, clientId: schema.numbers.clientId, driver: schema.numbers.driver }).from(schema.numbers).orderBy(schema.numbers.e164);
const poll = () => pollNumberOrders(setupApi(env(), ACCOUNT_FAKE.apiKey), ACCOUNT_FAKE.app, { now: new Date(Date.now() + 60_000) });

beforeEach(async () => {
  await resetDb();
  account.reset();
  await db.insert(schema.users).values({ id: ADMIN, email: "nadia@cape.test", name: "Nadia Admin", role: "admin", passwordHash: await hashPassword(PASSWORD) });
  auth.token = (await createSession(db, ADMIN, {})).token;
  await db.insert(schema.tenants).values({ id: "tnt_numbers", name: "Codefox" });
  await db.insert(schema.clients).values({ id: "cli_numbers", tenantId: "tnt_numbers", name: "Codefox line" });
  await sql`INSERT INTO provider_accounts (driver, api_key_box, api_key_hint, public_key, account_sid, texml_app_id, connection_id, verified_at, updated_by)
    VALUES ('telnyx', ${providerBox(env().APP_SECRET).encryptSecret(ACCOUNT_FAKE.apiKey)}, 'fake', ${publicKey}, ${ACCOUNT_FAKE.accountSid},
      ${ACCOUNT_FAKE.app}, ${ACCOUNT_FAKE.connection}, now(), ${ADMIN})`;
});

describe("attach a number (stage 6 B3)", () => {
  it("lists the account's numbers: on the app, on another connection, on none — beside Cape's own rows", async () => {
    const res = await numbersRoute.GET(request("GET", "/api/admin/provider/numbers"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.numbers.map((n: { e164: string; onApp: boolean; connectionName: string | null; cape: unknown }) => [n.e164, n.onApp, n.connectionName, n.cape]))
      .toEqual([["+14125550123", true, "Cape spike", null], ["+14125550134", false, "Office PBX", null], ["+14125550142", false, null, null]]);
    expect(body.clients).toEqual([{ id: "cli_numbers", name: "Codefox line" }]);
    expect(account.writes()).toEqual([]);
  });

  it("the signed-in admin's session is enough — one with no password (Codefox sign-in) attaches, never asked to sign in again; a team lead is refused, nothing sent", async () => {
    await db.update(schema.users).set({ passwordHash: null });
    expect((await attach({ phoneNumberId: "num-free" })).status).toBe(200);
    expect(await capeRows()).toEqual([{ e164: "+14125550142", clientId: "cli_numbers", driver: "telnyx" }]);
    account.reset();
    await db.insert(schema.users).values({ id: "usr_numbersleadxxxx", email: "lee@cape.test", name: "Lee Lead", role: "member", teamLead: true });
    auth.token = (await createSession(db, "usr_numbersleadxxxx", {})).token;
    const res = await attach({ phoneNumberId: "num-pbx", move: true });
    expect([res.status, await res.json()]).toEqual([403, { code: "forbidden" }]);
    expect(account.writes()).toEqual([]);
  });

  it("a number on no connection: PATCHed onto the app, read back, given its numbers row (the only client), access-logged", async () => {
    const res = await attach({ phoneNumberId: "num-free" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "attached", e164: "+14125550142", created: true });
    expect(account.writes()).toEqual([{ method: "PATCH", path: "/v2/phone_numbers/num-free", body: JSON.stringify({ connection_id: ACCOUNT_FAKE.app }) }]);
    expect(account.numbers.get("num-free")!.connection_id).toBe(ACCOUNT_FAKE.app);
    expect(await capeRows()).toEqual([{ e164: "+14125550142", clientId: "cli_numbers", driver: "telnyx" }]);
    const [log] = await db.select().from(schema.accessLog);
    expect([log.action, log.detail]).toEqual(["admin.provider.number_attach", { e164: "+14125550142", status: "attached", from: null, to: ACCOUNT_FAKE.app, row: "created" }]);
  });

  it("re-attaching a number already on the app sends nothing to Telnyx and leaves it as it was (the spike's acceptance case)", async () => {
    await sql`INSERT INTO numbers (id, e164, tenant_id, client_id, label, driver) VALUES ('num_spike', '+14125550123', 'tnt_numbers', 'cli_numbers', 'Codefox', 'telnyx')`;
    const res = await attach({ phoneNumberId: "num-cape" });
    expect(await res.json()).toMatchObject({ status: "already", e164: "+14125550123", numberId: "num_spike", created: false });
    expect(account.writes()).toEqual([]);
    expect(account.numbers.get("num-cape")!.connection_id).toBe(ACCOUNT_FAKE.app);
    expect((await db.select().from(schema.numbers))[0]).toMatchObject({ id: "num_spike", label: "Codefox", driver: "telnyx" });
  });

  it("a number on another connection is not taken without \"move it\" — then it moves, read back", async () => {
    let res = await attach({ phoneNumberId: "num-pbx" });
    expect([res.status, await res.json()]).toEqual([409, { code: "number_on_other_connection", connectionId: ACCOUNT_FAKE.otherConnection, connectionName: "Office PBX" }]);
    expect(account.writes()).toEqual([]);
    expect(await capeRows()).toEqual([]);
    res = await attach({ phoneNumberId: "num-pbx", move: true });
    expect(await res.json()).toMatchObject({ status: "attached", e164: "+14125550134" });
    expect(account.numbers.get("num-pbx")!.connection_id).toBe(ACCOUNT_FAKE.app);
    expect((await db.select().from(schema.accessLog))[0].detail).toMatchObject({ from: ACCOUNT_FAKE.otherConnection });
  });

  it("a PATCH Telnyx answers 200 but does not apply is a failure, not an attach — said by name (502 attach_not_applied), and no numbers row is made", async () => {
    account.patchIgnored = true;
    const res = await attach({ phoneNumberId: "num-free" });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ code: "attach_not_applied", provider: "Telnyx", readsBack: "(none)" });
    expect(await capeRows()).toEqual([]);
  });

  it("the Twilio number routes are not this instance's: 409 driver_setup_unsupported, nothing sent to either provider", async () => {
    const twilioList = await import("./twilio/numbers/route");
    const twilioAttach = await import("./twilio/numbers/attach/route");
    for (const res of [await twilioList.GET(request("GET", "/api/admin/provider/twilio/numbers")),
      await twilioAttach.POST(request("POST", "/api/admin/provider/twilio/numbers/attach", { sid: `PN${"1".repeat(32)}` }))])
      expect([res.status, await res.json()]).toEqual([409, { code: "driver_setup_unsupported", driver: "telnyx" }]);
    expect(account.writes()).toEqual([]);
    expect(await capeRows()).toEqual([]);
  });

  it("with two clients and none chosen, it asks which — before anything is sent", async () => {
    await db.insert(schema.clients).values({ id: "cli_second", tenantId: "tnt_numbers", name: "Second line" });
    const res = await attach({ phoneNumberId: "num-free" });
    expect([res.status, await res.json()]).toEqual([422, { code: "client_required", field: "clientId" }]);
    expect(account.writes()).toEqual([]);
    expect((await attach({ phoneNumberId: "num-free", clientId: "cli_second" })).status).toBe(200);
    expect(await capeRows()).toEqual([{ e164: "+14125550142", clientId: "cli_second", driver: "telnyx" }]);
  });
});

describe("buy a number (stage 6 B3, D22)", () => {
  it("searches US numbers with their costs; ZA shows its requirements and Mission Control instead — read-only", async () => {
    let res = await searchRoute.GET(request("GET", "/api/admin/provider/numbers/search?country=US&areaCode=412"));
    expect(await res.json()).toEqual({ country: "US", orderable: true, numbers: [
      { e164: "+14125550199", region: "PITTSBURGH, PA", upfrontCost: "1.00", monthlyCost: "1.00", currency: "USD" },
      { e164: "+14125550177", region: "PITTSBURGH, PA", upfrontCost: "1.00", monthlyCost: "1.00", currency: "USD" }] });
    res = await searchRoute.GET(request("GET", "/api/admin/provider/numbers/search?country=ZA"));
    const za = await res.json();
    expect(za).toMatchObject({ country: "ZA", orderable: false, portalUrl: "https://portal.telnyx.com/" });
    expect(za.requirements.map((r: { name: string }) => r.name)).toEqual(["Proof of address", "Identity document", "Company registration"]);
    expect(account.writes()).toEqual([]);
    res = await searchRoute.GET(request("GET", "/api/admin/provider/numbers/search?country=usa"));
    expect(res.status).toBe(400);
  });

  it("refuses a confirmation that is not the number, a changed cost, a taken number, and any ZA order — nothing ordered", async () => {
    let res = await order({ confirm: "+1 412 555 0198" });
    expect([res.status, await res.json()]).toEqual([422, { code: "confirmation_mismatch", field: "confirm" }]);
    res = await order({ upfrontCost: "0.50" });
    expect([res.status, (await res.json()).code]).toEqual([409, "cost_changed"]);
    res = await order({ e164: "+14125550111", confirm: "+14125550111" });
    expect([res.status, await res.json()]).toEqual([409, { code: "number_unavailable" }]);
    res = await order({ e164: "+27215550100", country: "ZA", confirm: "+27215550100" });
    expect([res.status, (await res.json()).code]).toEqual([409, "requirements_apply"]);
    expect(account.writes()).toEqual([]);
    expect(await db.select().from(schema.numberOrders)).toEqual([]);
  });

  it("a confirmed US order is placed on the app, recorded and logged; the poll makes it active and gives it its numbers row", async () => {
    const res = await order();
    expect(res.status).toBe(201);
    expect((await res.json()).order).toMatchObject({ e164: "+14125550199", state: "pending", upfrontCost: "1.00", monthlyCost: "1.00", currency: "USD" });
    expect(account.writes().map(w => [w.method, w.path, JSON.parse(w.body)])).toEqual([["POST", "/v2/number_orders",
      { phone_numbers: [{ phone_number: "+14125550199" }], connection_id: ACCOUNT_FAKE.app, customer_reference: "cape" }]]);
    expect((await db.select().from(schema.accessLog)).map(l => [l.action, l.subject])).toEqual([["admin.provider.number_order", "number:+14125550199"]]);
    expect(await poll()).toEqual({ checked: 1, settled: 1 });
    const [row] = await db.select().from(schema.numberOrders);
    expect(row).toMatchObject({ state: "active", detail: null });
    expect(row.numberId).toMatch(/^num_/);
    expect(await capeRows()).toEqual([{ e164: "+14125550199", clientId: "cli_numbers", driver: "telnyx" }]);
    // Settled: the next pass asks Telnyx nothing about it.
    const before = account.fake.requests.length;
    expect(await poll()).toEqual({ checked: 0, settled: 0 });
    expect(account.fake.requests.length).toBe(before);
    const listed = await (await ordersRoute.GET(request("GET", "/api/admin/provider/orders"))).json();
    expect(listed.orders.map((o: { e164: string; state: string }) => [o.e164, o.state])).toEqual([["+14125550199", "active"]]);
  });

  it("an order Telnyx parks at requirement-info-pending is \"requirements needed\" with no numbers row; a failed one is \"failed\"", async () => {
    account.outcome.set("+14125550199", "requirement-info-pending");
    account.outcome.set("+14125550177", "failure");
    expect((await order()).status).toBe(201);
    expect((await order({ e164: "+14125550177", confirm: "+14125550177" })).status).toBe(201);
    expect(await poll()).toEqual({ checked: 2, settled: 2 });
    const rows = await db.select({ e164: schema.numberOrders.e164, state: schema.numberOrders.state, detail: schema.numberOrders.detail }).from(schema.numberOrders)
      .orderBy(schema.numberOrders.e164);
    expect(rows).toEqual([{ e164: "+14125550177", state: "failed", detail: "pending" }, { e164: "+14125550199", state: "requirements_needed", detail: "requirement-info-pending" }]);
    expect(await capeRows()).toEqual([]);
  });

  it("the engine's pass exists only on an instance with a complete Telnyx account bound", async () => {
    const { bindProviderAtBoot } = await import("@/lib/config/provider");
    await bindProviderAtBoot(env());
    expect(numberOrderPass(env())).toBeTypeOf("function");
    expect(numberOrderPass({ ...env(), CAPE_VOICE_DRIVER: "twilio" })).toBeNull();
  });
});

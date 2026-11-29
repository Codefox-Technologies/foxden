import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Stage 6 B1/B2: an instance on Telnyx whose environment holds no `TELNYX_*`,
 * so its account is the one an admin saves in Settings → Provider. Routes are
 * called as Next calls them, with a real session row behind the cookie;
 * Telnyx is a loopback fake of the account API (`lib/test/telnyx-account.ts`).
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
const { telnyxRequest } = await import("@/lib/test/telnyx");
const { bindProviderAtBoot, markProviderBound, providerBox, providerTelnyx } = await import("@/lib/config/provider");
const { configuredDriver, connectDriver } = await import("@/lib/driver");
const { verifyTelnyxWebhook } = await import("@/lib/driver/telnyx/verify");
const providerRoute = await import("./route");
const connectRoute = await import("./connect/route");
const inventoryRoute = await import("./inventory/route");
const healthz = await import("@/app/api/healthz/route");

const account = hoisted.account;
afterAll(async () => {
  await account.close();
  for (const [k, v] of Object.entries(hoisted.keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const base = env().BASE_URL;
function request(method: string, url: string, body?: unknown) {
  return new Request(`${base}${url}`, { method, headers: { origin: base, "content-type": "application/json", "user-agent": "provider-test", "x-forwarded-for": "10.0.0.7" },
    body: body === undefined ? undefined : JSON.stringify(body) });
}
const PASSWORD = "correct horse battery staple";
const pair = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { publicKey: Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64"), pem: privateKey.export({ format: "pem", type: "pkcs8" }).toString() };
};
/** The pair `int-setup.ts` made: `telnyxRequest` signs with its private half by default. */
const keyA = { pem: process.env.CAPE_TEST_TELNYX_PRIVATE_KEY!,
  publicKey: Buffer.from(createPublicKey(createPrivateKey(process.env.CAPE_TEST_TELNYX_PRIVATE_KEY!)).export({ format: "jwk" }).x!, "base64url").toString("base64") };
const creds = (patch: Record<string, unknown> = {}) => ({ apiKey: ACCOUNT_FAKE.apiKey, publicKey: keyA.publicKey, accountSid: ACCOUNT_FAKE.accountSid, ...patch });
const save = (patch: Record<string, unknown> = {}) => providerRoute.PUT(request("PUT", "/api/admin/provider", { ...creds(), texmlAppId: ACCOUNT_FAKE.app, connectionId: ACCOUNT_FAKE.connection, ...patch }));
let admin: string;

beforeEach(async () => {
  await resetDb();
  account.reset();
  admin = "usr_provideradminxx";
  await db.insert(schema.users).values({ id: admin, email: "ada@cape.test", name: "Ada Admin", role: "admin", passwordHash: await hashPassword(PASSWORD) });
  auth.token = (await createSession(db, admin, {})).token;
});

describe("Settings → Provider with no TELNYX_* in the environment (stage 6 B1/B2)", () => {
  it("starts with no account: editable, and nothing for the engine to bind", async () => {
    const res = await providerRoute.GET(request("GET", "/api/admin/provider"));
    expect(res.status).toBe(200);
    expect((await res.json()).provider).toMatchObject({ driver: "telnyx", supported: true, source: "none", editable: true, unreadable: false, account: null });
    expect(await bindProviderAtBoot(env())).toEqual({ source: "none", credentials: null, accountSid: null, generation: null });
    expect(connectDriver(env())).toBeNull();
  });

  it("B2 connect: a malformed public key is refused before any request; a wrong key and a wrong account are each refused by name; nothing is written anywhere", async () => {
    let res = await connectRoute.POST(request("POST", "/api/admin/provider/connect", creds({ publicKey: "not-a-key" })));
    expect([res.status, await res.json()]).toEqual([422, { code: "public_key_shape", field: "publicKey" }]);
    expect(account.fake.requests).toEqual([]);
    res = await connectRoute.POST(request("POST", "/api/admin/provider/connect", creds({ apiKey: "KEYwrongwrongwrong" })));
    expect([res.status, await res.json()]).toEqual([422, { code: "api_key_refused", field: "apiKey", status: 401 }]);
    res = await connectRoute.POST(request("POST", "/api/admin/provider/connect", creds({ accountSid: "00000000-0000-4000-8000-000000000000" })));
    expect([res.status, await res.json()]).toEqual([422, { code: "account_not_found", field: "accountSid", status: 404 }]);
    expect(account.writes()).toEqual([]);
    expect(await db.select().from(schema.providerAccounts)).toEqual([]);
  });

  it("27 Nov 2026: a key that may not read the balance still connects, proven on the outbound profiles, with no balance shown", async () => {
    account.balanceForbidden = true;
    const res = await connectRoute.POST(request("POST", "/api/admin/provider/connect", creds()));
    expect(res.status).toBe(200);
    expect((await res.json()).balance).toEqual({ amount: null, currency: null, availableCredit: null });
    expect(account.fake.requests.some(r => r.method === "GET" && r.path === "/v2/outbound_voice_profiles")).toBe(true);
    expect(account.writes()).toEqual([]);
    // A key that is wrong outright is still refused.
    const wrong = await connectRoute.POST(request("POST", "/api/admin/provider/connect", creds({ apiKey: "KEYwrongwrongwrong" })));
    expect([wrong.status, await wrong.json()]).toEqual([422, { code: "api_key_refused", field: "apiKey", status: 401 }]);
  });
  it("B2 connect: the right set answers with the balance and a read-only inventory, this instance's app and connection marked", async () => {
    const res = await connectRoute.POST(request("POST", "/api/admin/provider/connect", creds()));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.balance).toEqual({ amount: "9.12", currency: "USD", availableCredit: "9.12" });
    expect(body.inventory.apps.map((a: { id: string; matchesInstance: boolean }) => [a.id, a.matchesInstance])).toEqual([[ACCOUNT_FAKE.app, true], ["3060000000000000099", false]]);
    expect(body.inventory.connections.map((c: { id: string; matchesInstance: boolean }) => [c.id, c.matchesInstance])).toEqual([[ACCOUNT_FAKE.connection, true], [ACCOUNT_FAKE.otherConnection, false]]);
    expect(body.inventory.numbers.map((n: { e164: string }) => n.e164)).toEqual(["+14125550123", "+14125550134", "+14125550142"]);
    expect(JSON.stringify(body)).not.toContain(ACCOUNT_FAKE.apiKey);
    expect(account.writes()).toEqual([]);
    expect(account.fake.requests.every(r => r.method === "GET" && r.authorization === `Bearer ${ACCOUNT_FAKE.apiKey}`)).toBe(true);
    expect(await db.select().from(schema.providerAccounts)).toEqual([]);
  });

  it("B1 save: seals the key, logs the change without it, and says the engine has not picked it up", async () => {
    const res = await save();
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(ACCOUNT_FAKE.apiKey);
    expect(JSON.parse(text).provider).toMatchObject({ source: "db", editable: true, unreadable: false,
      account: { apiKeyHint: "fake", accountSid: ACCOUNT_FAKE.accountSid, texmlAppId: ACCOUNT_FAKE.app, connectionId: ACCOUNT_FAKE.connection, updatedBy: "Ada Admin" },
      engine: { generation: 1, boundGeneration: null, pending: true } });
    const [row] = await db.select().from(schema.providerAccounts);
    expect(row.apiKeyBox).toMatch(/^v1:/);
    expect(row.apiKeyBox).not.toContain(ACCOUNT_FAKE.apiKey);
    expect(providerBox(env().APP_SECRET).decryptSecret(row.apiKeyBox)).toBe(ACCOUNT_FAKE.apiKey);
    const log = await db.select().from(schema.accessLog);
    expect(log.map(l => [l.action, l.subject, l.userId])).toEqual([["admin.provider.update", "provider:telnyx", admin]]);
    expect(JSON.stringify(log[0].detail)).not.toContain(ACCOUNT_FAKE.apiKey);
    expect(log[0].detail).toMatchObject({ generation: 1, apiKeyReplaced: true, apiKeyHint: "fake" });
    expect(account.writes()).toEqual([]);
  });

  it("the signed-in admin's session is enough: one with no password (Codefox sign-in) saves the account, never asked to sign in again; an agent is refused", async () => {
    await db.update(schema.users).set({ passwordHash: null });
    expect((await save()).status).toBe(200);
    await db.insert(schema.users).values({ id: "usr_provideragentxx", email: "sam@cape.test", name: "Sam Agent", role: "member" });
    auth.token = (await createSession(db, "usr_provideragentxx", {})).token;
    const res = await save({ apiKey: undefined });
    expect([res.status, await res.json()]).toEqual([403, { code: "forbidden" }]);
  });

  it("B1 save: refuses an app or a connection that is not on the account, and a key Telnyx refuses — nothing saved", async () => {
    let res = await save({ texmlAppId: "999" });
    expect([res.status, await res.json()]).toEqual([422, { code: "app_not_on_account", field: "texmlAppId" }]);
    res = await save({ connectionId: "999" });
    expect([res.status, await res.json()]).toEqual([422, { code: "connection_not_on_account", field: "connectionId" }]);
    res = await save({ apiKey: "KEYwrongwrongwrong" });
    expect(res.status).toBe(422);
    expect(await db.select().from(schema.providerAccounts)).toEqual([]);
  });

  it("B1: the saved account drives the worker's driver once bound at boot — its key, its account, its connection — and healthz says when a newer save is pending", async () => {
    expect((await save()).status).toBe(200);
    const config = await bindProviderAtBoot(env());
    expect(config).toMatchObject({ source: "db", accountSid: ACCOUNT_FAKE.accountSid, generation: 1 });
    const driver = connectDriver(env())!;
    expect(driver).not.toBeNull();
    expect([driver.scope, driver.joinApp, configuredDriver(env())]).toEqual([ACCOUNT_FAKE.accountSid, ACCOUNT_FAKE.connection, "telnyx"]);
    account.fake.on("GET", /\/Calls\/v3:probe$/, () => ({ json: { status: "in-progress" } }));
    await driver.reads.fetchCall(ACCOUNT_FAKE.accountSid, "v3:probe");
    const probe = account.fake.requests.at(-1)!;
    expect([probe.path, probe.authorization]).toEqual([`/v2/texml/Accounts/${ACCOUNT_FAKE.accountSid}/Calls/v3:probe`, `Bearer ${ACCOUNT_FAKE.apiKey}`]);
    const health = async () => (await (await healthz.GET()).json()) as { driver: string | null; providerConfigPending: boolean };
    expect(await health()).toMatchObject({ driver: "telnyx", providerConfigPending: true });
    await markProviderBound(config!);
    expect(await health()).toMatchObject({ driver: "telnyx", providerConfigPending: false });
    // A second save moves the generation on; the bound worker keeps the first until it restarts.
    expect((await save({ apiKey: undefined, texmlAppId: "3060000000000000099" })).status).toBe(200);
    expect(await health()).toMatchObject({ providerConfigPending: true });
    expect((await (await providerRoute.GET(request("GET", "/api/admin/provider"))).json()).provider.engine).toMatchObject({ generation: 2, boundGeneration: 1, pending: true });
  });

  it("B1: a new public key verifies in Next at once — the generation moved, no restart", async () => {
    expect((await save()).status).toBe(200);
    const body = { AccountSid: ACCOUNT_FAKE.accountSid, CallSid: "v3:abc", CallStatus: "completed" };
    const verify = async (pem: string) => (await verifyTelnyxWebhook(telnyxRequest("/api/voice/telnyx/call-status", body, { privateKeyPem: pem })))!;
    expect((await verify(keyA.pem)).result).toEqual({ valid: true, keyUsed: "current" });
    const keyB = pair();
    expect((await verify(keyB.pem)).result).toEqual({ valid: false, reason: "bad_signature" });
    expect((await save({ apiKey: undefined, publicKey: keyB.publicKey })).status).toBe(200);
    const after = await verify(keyB.pem);
    expect([after.result, after.scope, after.credentials?.texmlAppId]).toEqual([{ valid: true, keyUsed: "current" }, ACCOUNT_FAKE.accountSid, ACCOUNT_FAKE.app]);
    expect((await verify(keyA.pem)).result).toEqual({ valid: false, reason: "bad_signature" });
    // Next's own synchronous readers (the menu's identity check) see the same account.
    expect(providerTelnyx(env()).credentials?.publicKey).toBe(keyB.publicKey);
  });

  it("B1: a box that no longer opens (APP_SECRET changed) refuses the worker's boot by name; the screen says so and asks for the key again", async () => {
    expect((await save()).status).toBe(200);
    await sql`UPDATE provider_accounts SET api_key_box = ${providerBox("another-app-secret-another-app-secret").encryptSecret("KEY")}`;
    await expect(bindProviderAtBoot(env())).rejects.toThrow("provider_credentials_unreadable");
    expect((await (await providerRoute.GET(request("GET", "/api/admin/provider"))).json()).provider).toMatchObject({ source: "db", unreadable: true });
    let res = await save({ apiKey: undefined });
    expect([res.status, await res.json()]).toEqual([422, { code: "api_key_required", field: "apiKey" }]);
    res = await connectRoute.POST(request("POST", "/api/admin/provider/connect", creds({ apiKey: undefined })));
    expect([res.status, await res.json()]).toEqual([422, { code: "api_key_required", field: "apiKey" }]);
    // Entering it again seals it under today's APP_SECRET.
    expect((await save()).status).toBe(200);
    expect(await bindProviderAtBoot(env())).toMatchObject({ source: "db", generation: 2 });
  });

  it("B2 inventory: the account in use, read-only; refused while none is connected", async () => {
    let res = await inventoryRoute.GET(request("GET", "/api/admin/provider/inventory"));
    expect([res.status, await res.json()]).toEqual([409, { code: "provider_not_connected" }]);
    await save();
    res = await inventoryRoute.GET(request("GET", "/api/admin/provider/inventory"));
    expect(res.status).toBe(200);
    expect((await res.json()).inventory.numbers).toHaveLength(3);
    expect(account.writes()).toEqual([]);
  });
});

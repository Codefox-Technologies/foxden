import { randomUUID } from "node:crypto";
import { startFakeTelnyx, type FakeTelnyx } from "./fake-telnyx";

/**
 * Stage 6: a loopback fake of the Telnyx account API Settings → Provider uses —
 * the key check (`/v2/balance`), the account check (the TeXML Calls list), the
 * inventory lists, a number's read and attach (`PATCH /v2/phone_numbers/{id}`),
 * the number search with costs, ZA's requirements, and number orders that a
 * poll moves on. Shapes are the OpenAPI spec's (`team-telnyx/openapi`
 * spec3.json, read); anything it does not say is labelled here.
 *  - A bearer other than `apiKey` is a 401 on every path (keys have no scopes).
 *  - The TeXML Calls list of any account but `accountSid` is a 404 (not
 *    documented; what the script's account check has relied on since slice 2).
 *  - An order is `pending` when placed; the first poll moves each number to
 *    its `outcome` (default `success`), and a successful number joins the
 *    account on the order's `connection_id`.
 */
export interface AccountNumber { id: string; phone_number: string; connection_id: string | null; connection_name: string | null; status: string }
export interface AccountOrder { id: string; status: "pending" | "success" | "failure"; connection_id: string | null; customer_reference: string | null;
  requirements_met: boolean; phone_numbers: Array<{ id: string; phone_number: string; status: "pending" | "success" | "failure"; requirements_status: string;
    requirements_met: boolean }>; polls: number }
export type OrderOutcome = "success" | "failure" | "requirement-info-pending";

export interface TelnyxAccountFake {
  url: string; fake: FakeTelnyx; apiKey: string; accountSid: string;
  balance: { balance: string; currency: string; available_credit: string };
  apps: Array<Record<string, unknown>>; connections: Array<Record<string, unknown>>; profiles: Array<Record<string, unknown>>;
  numbers: Map<string, AccountNumber>;
  available: Array<{ phone_number: string; country: string; ndc: string; upfront: string; monthly: string }>;
  orders: Map<string, AccountOrder>;
  /** Stage 6 B4: Media Storage, by name. */
  media: Map<string, { bytes: Buffer; contentType: string; expiresAt: string }>;
  /** Stage 6 B4: writes Telnyx answers 200 to but does not apply (the read-back must catch it), by path prefix. */
  ignoreWrites: string[];
  /** Stage 6 B5: how many failed deliveries `GET /v2/webhook_deliveries` reports. */
  failedDeliveries: number;
  /** What a number's first poll turns into. */
  outcome: Map<string, OrderOutcome>;
  /** A PATCH that answers 200 but changes nothing (the read-back must catch it). */
  patchIgnored: boolean;
  /** A member's key whose Telnyx role has no billing rights: `/v2/balance` answers 403. */
  balanceForbidden: boolean;
  /** Every request answers 503. */
  down: boolean;
  writes(): Array<{ method: string; path: string; body: string }>;
  reset(): void;
  close(): Promise<void>;
}

export const ACCOUNT_FAKE = { apiKey: "KEY0123456789fake", accountSid: "2b1d6e1c-0b9e-4b9a-8e57-6a4c2f1d9e30", app: "2888000000000000010",
  connection: "2888000000000000020", otherConnection: "2888000000000000001", profile: "2888000000000000030" };

export async function startTelnyxAccount(baseUrl: string): Promise<TelnyxAccountFake> {
  const fake = await startFakeTelnyx();
  const base = baseUrl.replace(/\/$/, "");
  const a: TelnyxAccountFake = {
    url: fake.url, fake, apiKey: ACCOUNT_FAKE.apiKey, accountSid: ACCOUNT_FAKE.accountSid,
    balance: { balance: "9.12", currency: "USD", available_credit: "9.12" }, apps: [], connections: [], profiles: [], numbers: new Map(), available: [],
    orders: new Map(), outcome: new Map(), patchIgnored: false, balanceForbidden: false, down: false, media: new Map(), ignoreWrites: [], failedDeliveries: 0,
    writes: () => fake.requests.filter(r => r.method !== "GET").map(r => ({ method: r.method, path: r.path, body: r.body })),
    reset() { fake.reset(); seed(); routes(); },
    close: () => fake.close(),
  };
  function seed() {
    a.apiKey = ACCOUNT_FAKE.apiKey; a.accountSid = ACCOUNT_FAKE.accountSid; a.patchIgnored = false; a.balanceForbidden = false; a.down = false;
    a.balance = { balance: "9.12", currency: "USD", available_credit: "9.12" };
    // As the spike's were made by hand: as Cape needs them, and untagged.
    a.apps = [{ id: ACCOUNT_FAKE.app, friendly_name: "Cape spike", voice_url: `${base}/api/voice/telnyx/incoming`, voice_method: "post",
      status_callback: `${base}/api/voice/telnyx/call-status`, status_callback_method: "post",
      voice_fallback_url: "https://api.telnyx.com/v2/media/cape-fallback.xml", outbound: { outbound_voice_profile_id: ACCOUNT_FAKE.profile }, tags: [] },
    { id: "3060000000000000099", friendly_name: "Someone else's app", voice_url: "https://elsewhere.example/voice", voice_fallback_url: null, outbound: {}, tags: [] }];
    a.connections = [{ id: ACCOUNT_FAKE.connection, connection_name: "Cape agents", webhook_event_url: `${base}/api/voice/telnyx/agent-join`, webhook_api_version: "texml",
      sip_uri_calling_preference: "disabled", outbound: { call_parking_enabled: true }, tags: [] },
      { id: ACCOUNT_FAKE.otherConnection, connection_name: "Office PBX", webhook_event_url: null, outbound: {}, tags: [] }];
    a.profiles = [{ id: ACCOUNT_FAKE.profile, name: "Cape transfers", enabled: true, whitelisted_destinations: ["US", "ZA", "AE", "GB"],
      concurrent_call_limit: 3, daily_spend_limit: "10.00", daily_spend_limit_enabled: true, max_destination_rate: 0.5, tags: ["cape"] }];
    a.media = new Map(); a.ignoreWrites = []; a.failedDeliveries = 0;
    a.numbers = new Map([
      ["num-cape", { id: "num-cape", phone_number: "+14125550123", connection_id: ACCOUNT_FAKE.app, connection_name: "Cape spike", status: "active" }],
      ["num-pbx", { id: "num-pbx", phone_number: "+14125550134", connection_id: ACCOUNT_FAKE.otherConnection, connection_name: "Office PBX", status: "active" }],
      ["num-free", { id: "num-free", phone_number: "+14125550142", connection_id: null, connection_name: null, status: "active" }]]);
    a.available = [{ phone_number: "+14125550199", country: "US", ndc: "412", upfront: "1.00", monthly: "1.00" },
      { phone_number: "+14125550177", country: "US", ndc: "412", upfront: "1.00", monthly: "1.00" },
      { phone_number: "+12125550100", country: "US", ndc: "212", upfront: "1.00", monthly: "1.50" }];
    a.orders = new Map(); a.outcome = new Map();
  }
  const page = <T>(data: T[]) => ({ json: { data, meta: { total_pages: 1, total_results: data.length, page_number: 1, page_size: 250 } } });
  function routes() {
    const guard = (handler: Parameters<FakeTelnyx["on"]>[2]): Parameters<FakeTelnyx["on"]>[2] => (req, m) => {
      if (a.down) return { status: 503, json: { errors: [{ code: "90000", title: "Service unavailable" }] } };
      if (req.authorization !== `Bearer ${a.apiKey}`) return { status: 401, json: { errors: [{ code: "10009", title: "Authentication failed" }] } };
      return handler(req, m);
    };
    const on = (method: "GET" | "POST" | "PATCH" | "PUT", path: RegExp, handler: Parameters<FakeTelnyx["on"]>[2]) => fake.on(method, path, guard(handler));
    const ignored = (path: string) => a.ignoreWrites.some(p => path.startsWith(p));
    const notFound = { status: 404, json: { errors: [{ code: "10005", title: "Resource not found" }] } };
    // Stage 6 B4: one resource read, created, or PATCHed (merged; `outbound` replaced whole, as the docs say a sent object is).
    const resource = (list: () => Array<Record<string, unknown>>, path: string) => {
      on("GET", new RegExp(`^/v2/${path}/([^/]+)$`), (_r, m) => { const x = list().find(i => i.id === m[1]); return x ? { json: { data: x } } : notFound; });
      on("PATCH", new RegExp(`^/v2/${path}/([^/]+)$`), (r, m) => {
        const x = list().find(i => i.id === m[1]);
        if (!x) return notFound;
        if (!ignored(r.path)) Object.assign(x, JSON.parse(r.body || "{}"));
        return { json: { data: x } };
      });
      on("POST", new RegExp(`^/v2/${path}$`), r => {
        const x = { id: String(3070000000000000000n + BigInt(list().length + Math.floor(Math.random() * 1000))), tags: [], ...JSON.parse(r.body || "{}") };
        if (!ignored(r.path)) list().push(x);
        return { status: 201, json: { data: x } };
      });
    };
    resource(() => a.apps, "texml_applications");
    resource(() => a.connections, "credential_connections");
    resource(() => a.profiles, "outbound_voice_profiles");
    const form = (r: { raw: Buffer; contentType: string | null }) => new Response(new Uint8Array(r.raw), { headers: { "content-type": r.contentType ?? "" } }).formData();
    const save = async (name: string, r: { raw: Buffer; contentType: string | null; path: string }) => {
      const f = await form(r), media = f.get("media") as File;
      if (!ignored(r.path)) a.media.set(name, { bytes: Buffer.from(await media.arrayBuffer()), contentType: media.type,
        expiresAt: new Date(Date.now() + Number(f.get("ttl_secs") ?? 172800) * 1000).toISOString() });
      return { json: { data: { media_name: name } } };
    };
    on("GET", /^\/v2\/media\/([^/]+)\/download$/, (_r, m) => a.media.has(m[1]) ? { bytes: a.media.get(m[1])!.bytes } : notFound);
    on("GET", /^\/v2\/media\/([^/]+)$/, (_r, m) => { const f = a.media.get(m[1]); return f ? { json: { data: { media_name: m[1], content_type: f.contentType, expires_at: f.expiresAt } } } : notFound; });
    on("POST", /^\/v2\/media$/, async r => save(String((await form(r)).get("media_name")), r));
    on("PUT", /^\/v2\/media\/([^/]+)$/, (r, m) => a.media.has(m[1]) ? save(m[1], r) : notFound);
    on("GET", /^\/v2\/webhook_deliveries$/, () => ({ json: { data: Array.from({ length: Math.min(1, a.failedDeliveries) }, () => ({ status: "failed" })),
      meta: { total_results: a.failedDeliveries, page_size: 1, page_number: 1, total_pages: a.failedDeliveries } } }));
    on("GET", /^\/v2\/balance$/, () => a.balanceForbidden ? { status: 403, json: { errors: [{ code: "10010", title: "Forbidden" }] } } : ({ json: { data: { record_type: "balance", ...a.balance, credit_limit: "0.00", pending: "0.00" } } }));
    on("GET", /^\/v2\/texml\/Accounts\/([^/]+)\/Calls$/, (_r, m) => m[1] === a.accountSid
      ? { json: { calls: [], page: 0, page_size: 1, next_page_uri: null } } : { status: 404, json: { errors: [{ code: "10005", title: "Resource not found" }] } });
    on("GET", /^\/v2\/texml_applications$/, () => page(a.apps));
    on("GET", /^\/v2\/credential_connections$/, () => page(a.connections));
    on("GET", /^\/v2\/outbound_voice_profiles$/, r => { const named = r.query.get("filter[name][contains]");
      return page(a.profiles.filter(p => !named || String(p.name ?? "").includes(named))); });
    on("GET", /^\/v2\/phone_numbers$/, r => {
      const want = r.query.get("filter[phone_number]");
      return page([...a.numbers.values()].filter(n => !want || n.phone_number === want));
    });
    on("GET", /^\/v2\/phone_numbers\/([^/]+)$/, (_r, m) => a.numbers.has(m[1]) ? { json: { data: a.numbers.get(m[1]) } } : { status: 404, json: { errors: [{ title: "Not found" }] } });
    on("PATCH", /^\/v2\/phone_numbers\/([^/]+)$/, (r, m) => {
      const n = a.numbers.get(m[1]);
      if (!n) return { status: 404, json: { errors: [{ title: "Not found" }] } };
      const body = JSON.parse(r.body || "{}") as { connection_id?: string };
      if (!a.patchIgnored && body.connection_id !== undefined) {
        n.connection_id = body.connection_id;
        n.connection_name = String(a.apps.find(x => x.id === body.connection_id)?.friendly_name ?? a.connections.find(x => x.id === body.connection_id)?.connection_name ?? "");
      }
      return { json: { data: n } };
    });
    on("GET", /^\/v2\/available_phone_numbers$/, r => {
      const country = r.query.get("filter[country_code]"), ndc = r.query.get("filter[national_destination_code]"), contains = r.query.get("filter[phone_number][contains]");
      const limit = Number(r.query.get("filter[limit]") ?? 10);
      return { json: { data: a.available.filter(n => n.country === country && (!ndc || n.ndc === ndc) && (!contains || n.phone_number.includes(contains))).slice(0, limit).map(n => ({
        record_type: "available_phone_number", phone_number: n.phone_number, reservable: true, quickship: true,
        region_information: [{ region_type: "rate_center", region_name: "PITTSBURGH" }, { region_type: "state", region_name: "PA" }],
        cost_information: { upfront_cost: n.upfront, monthly_cost: n.monthly, currency: "USD" }, features: [{ name: "voice" }, { name: "sms" }] })),
        metadata: { total_results: 2, best_effort_results: 0 } } };
    });
    on("GET", /^\/v2\/regulatory_requirements$/, r => r.query.get("filter[country_code]") === "ZA"
      ? { json: { data: [{ country_code: "ZA", phone_number_type: r.query.get("filter[phone_number_type]") ?? "local", action: "ordering", regulatory_requirements: [
        { id: randomUUID(), name: "Proof of address", field_type: "document", description: "Utility bill or bank statement under 3 months old" },
        { id: randomUUID(), name: "Identity document", field_type: "document", description: "South African ID or passport of the account holder" },
        { id: randomUUID(), name: "Company registration", field_type: "document", description: "CIPC registration certificate" }] }] } }
      : { json: { data: [] } });
    on("POST", /^\/v2\/number_orders$/, r => {
      const body = JSON.parse(r.body) as { phone_numbers: Array<{ phone_number: string }>; connection_id?: string; customer_reference?: string };
      const order: AccountOrder = { id: randomUUID(), status: "pending", connection_id: body.connection_id ?? null, customer_reference: body.customer_reference ?? null,
        requirements_met: true, polls: 0, phone_numbers: body.phone_numbers.map(p => ({ id: randomUUID(), phone_number: p.phone_number, status: "pending",
          requirements_status: "pending", requirements_met: true })) };
      a.orders.set(order.id, order);
      return { json: { data: view(order) } };
    });
    on("GET", /^\/v2\/number_orders\/([^/]+)$/, (_r, m) => {
      const order = a.orders.get(m[1]);
      if (!order) return { status: 404, json: { errors: [{ title: "Not found" }] } };
      if (order.polls++ === 0) {
        for (const p of order.phone_numbers) {
          const outcome = a.outcome.get(p.phone_number) ?? "success";
          if (outcome === "success") {
            p.status = "success"; p.requirements_status = "approved";
            const id = randomUUID();
            a.numbers.set(id, { id, phone_number: p.phone_number, connection_id: order.connection_id, connection_name: "Cape spike", status: "active" });
          } else if (outcome === "failure") p.status = "failure";
          else { p.requirements_status = outcome; p.requirements_met = false; }
        }
        const statuses = order.phone_numbers.map(p => p.status);
        order.requirements_met = order.phone_numbers.every(p => p.requirements_met);
        order.status = statuses.every(s => s === "success") ? "success" : statuses.some(s => s === "failure") ? "failure" : "pending";
      }
      return { json: { data: view(order) } };
    });
  }
  const view = (o: AccountOrder) => ({ id: o.id, record_type: "number_order", status: o.status, connection_id: o.connection_id, customer_reference: o.customer_reference,
    requirements_met: o.requirements_met, phone_numbers_count: o.phone_numbers.length, phone_numbers: o.phone_numbers.map(p => ({ ...p, record_type: "number_order_phone_number" })),
    created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
  seed(); routes();
  return a;
}

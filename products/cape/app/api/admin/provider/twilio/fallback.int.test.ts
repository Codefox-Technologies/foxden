import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import twilio from "twilio";

/**
 * The outage message on a Twilio instance (`lib/provider/twilio/fallback.ts`): the guided Bins, the saved
 * Bin 2 URL (instance_settings, 0101) and the voice fallback set on Cape's numbers through the attach path, against an
 * account held at the twilio library's HTTP seam (nothing reaches Twilio).
 */
const hoisted = vi.hoisted(() => {
  const keep = process.env.CAPE_VOICE_DRIVER;
  process.env.CAPE_VOICE_DRIVER = "twilio";
  return { keep };
});
const auth = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined), set: () => {} }),
}));

const { env } = await import("@/lib/config/env");
const { db, sql } = await import("@/lib/db/client");
const schema = await import("@/lib/db/schema");
const { createSession } = await import("@/lib/auth/session");
const { resetDb } = await import("@/lib/test/db");
const fallbackRoute = await import("./fallback/route");
const attachRoute = await import("./numbers/attach/route");

afterAll(() => { if (hoisted.keep === undefined) delete process.env.CAPE_VOICE_DRIVER; else process.env.CAPE_VOICE_DRIVER = hoisted.keep; });

const base = env().BASE_URL.replace(/\/$/, "");
const request = (method: string, url: string, body?: unknown) => new Request(`${base}${url}`, { method,
  headers: { origin: base, "content-type": "application/json", "user-agent": "fallback-test" }, body: body === undefined ? undefined : JSON.stringify(body) });
const ADMIN = "usr_fallbackadminxx";
const BIN1 = "https://handler.twilio.com/twiml/EH" + "1".repeat(32);
const BIN2 = "https://handler.twilio.com/twiml/EH" + "2".repeat(32);
const PN = (n: number) => "PN" + String(n).repeat(32);

type Num = Record<string, string | null>;
let account: Map<string, Num>;
let writes: Array<{ sid: string; data: Record<string, unknown> }>;
/** The account's Incoming Phone Numbers, answered at the library's request seam: list, fetch, update. */
function holdAccount() {
  vi.spyOn(twilio.RequestClient.prototype, "request").mockImplementation((async (opts: { method: string; uri: string; data?: Record<string, string> }) => {
    const path = new URL(opts.uri).pathname;
    const answer = (body: unknown) => ({ statusCode: 200, body: JSON.stringify(body), headers: {} });
    if (path.endsWith("/IncomingPhoneNumbers.json")) return answer({ incoming_phone_numbers: [...account.values()], next_page_uri: null });
    const sid = /IncomingPhoneNumbers\/(PN\w+)\.json$/.exec(path)?.[1];
    if (!sid || !account.has(sid)) return { statusCode: 404, body: JSON.stringify({ status: 404, message: "not found" }), headers: {} };
    if (opts.method === "post") {
      writes.push({ sid, data: opts.data ?? {} });
      const map: Record<string, string> = { VoiceUrl: "voice_url", VoiceMethod: "voice_method", StatusCallback: "status_callback", StatusCallbackMethod: "status_callback_method",
        VoiceFallbackUrl: "voice_fallback_url", VoiceFallbackMethod: "voice_fallback_method", VoiceApplicationSid: "voice_application_sid", TrunkSid: "trunk_sid" };
      const n = account.get(sid)!;
      for (const [k, v] of Object.entries(opts.data ?? {})) if (map[k]) n[map[k]] = v;
    }
    return answer(account.get(sid));
  }) as never);
}
const number = (sid: string, e164: string, patch: Num = {}): Num => ({ sid, phone_number: e164, friendly_name: e164, voice_url: "", voice_method: "POST",
  status_callback: "", status_callback_method: "POST", voice_application_sid: "", trunk_sid: "", voice_fallback_url: "", voice_fallback_method: "POST", ...patch });
const onCape = { voice_url: `${base}/api/voice/twilio/incoming`, status_callback: `${base}/api/voice/twilio/call-status` };

beforeEach(async () => {
  await resetDb();
  // instance_settings survives resetDb (it holds the instance's one row): clear what this file writes.
  await sql`UPDATE instance_settings SET twilio_fallback_url = NULL`;
  await db.insert(schema.users).values({ id: ADMIN, email: "fay@cape.test", name: "Fay Admin", role: "admin" });
  auth.token = (await createSession(db, ADMIN, {})).token;
  await db.insert(schema.tenants).values({ id: "tnt_fallback", name: "Codefox" });
  await db.insert(schema.clients).values({ id: "cli_fallback", tenantId: "tnt_fallback", name: "Codefox line" });
  await sql`INSERT INTO numbers (id, e164, tenant_id, client_id, label, driver) VALUES ('num_fb1', '+27100000001', 'tnt_fallback', 'cli_fallback', 'Line', 'twilio')`;
  account = new Map([[PN(1), number(PN(1), "+27100000001", onCape)], [PN(2), number(PN(2), "+27100000002", { voice_url: "https://demo.twilio.com/welcome/voice/" })]]);
  writes = [];
  holdAccount();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("Settings → Provider → Outage message (Twilio)", () => {
  it("shows Bin 1, then Bin 2 built for the Bin 1 URL pasted; refuses a URL that is not a Bin; sends nothing", async () => {
    let res = await fallbackRoute.GET(request("GET", "/api/admin/provider/twilio/fallback"));
    let body = await res.json();
    expect([res.status, body.url, body.fallbackBin]).toEqual([200, null, null]);
    expect(body.hangupBin).toContain("<Hangup/>");
    res = await fallbackRoute.GET(request("GET", `/api/admin/provider/twilio/fallback?hangupBinUrl=${encodeURIComponent(BIN1)}`));
    body = await res.json();
    expect(body.fallbackBin).toContain(`action="${BIN1}"`);
    expect(body.fallbackBin).toContain(`${base}/api/voice/recording-status?outage=1`);
    res = await fallbackRoute.GET(request("GET", "/api/admin/provider/twilio/fallback?hangupBinUrl=https%3A%2F%2Fexample.com%2Fbin"));
    expect([res.status, await res.json()]).toEqual([422, { code: "fallback_bin_url_invalid", field: "hangupBinUrl" }]);
    expect(writes).toEqual([]);
  });

  it("a bad Bin 2 URL, or Bin 1's pasted twice, is refused: nothing saved, nothing sent", async () => {
    for (const [url, code] of [["https://example.com/x", "fallback_bin_url_invalid"], [BIN1, "fallback_bin_is_hangup_bin"]]) {
      const res = await fallbackRoute.PUT(request("PUT", "/api/admin/provider/twilio/fallback", { url, hangupBinUrl: BIN1 }));
      expect([res.status, (await res.json()).code]).toEqual([422, code]);
    }
    expect((await sql`SELECT twilio_fallback_url FROM instance_settings`)[0].twilio_fallback_url).toBeNull();
    expect(writes).toEqual([]);
  });

  it("saves Bin 2, sets it on each Cape number (read back), access-logged; a number attached later gets it in the same request", async () => {
    let res = await fallbackRoute.PUT(request("PUT", "/api/admin/provider/twilio/fallback", { url: BIN2, hangupBinUrl: BIN1 }));
    expect([res.status, await res.json()]).toEqual([200, { url: BIN2, numbers: [{ e164: "+27100000001", status: "attached" }] }]);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ sid: PN(1), data: { VoiceFallbackUrl: BIN2, VoiceFallbackMethod: "POST" } });
    expect(account.get(PN(1))!.voice_fallback_url).toBe(BIN2);
    expect((await sql`SELECT twilio_fallback_url FROM instance_settings`)[0].twilio_fallback_url).toBe(BIN2);
    const [log] = await db.select().from(schema.accessLog);
    expect([log.action, log.detail]).toEqual(["admin.provider.fallback", { url: BIN2, previous: null }]);

    // Again: already on it, nothing sent.
    writes = [];
    res = await fallbackRoute.PUT(request("PUT", "/api/admin/provider/twilio/fallback", { url: BIN2 }));
    expect((await res.json()).numbers).toEqual([{ e164: "+27100000001", status: "already" }]);
    expect(writes).toEqual([]);

    res = await attachRoute.POST(request("POST", "/api/admin/provider/twilio/numbers/attach", { sid: PN(2) }));
    expect(await res.json()).toMatchObject({ status: "attached", e164: "+27100000002", fallback: { url: BIN2, bin: true } });
    expect(writes).toHaveLength(1);
    expect(writes[0].data).toMatchObject({ VoiceUrl: `${base}/api/voice/twilio/incoming`, VoiceFallbackUrl: BIN2, VoiceFallbackMethod: "POST" });
  });

  it("a team lead is refused, nothing saved or sent", async () => {
    await db.insert(schema.users).values({ id: "usr_fallbackleadxxx", email: "lee@cape.test", name: "Lee Lead", role: "member", teamLead: true });
    auth.token = (await createSession(db, "usr_fallbackleadxxx", {})).token;
    const res = await fallbackRoute.PUT(request("PUT", "/api/admin/provider/twilio/fallback", { url: BIN2 }));
    expect([res.status, await res.json()]).toEqual([403, { code: "forbidden" }]);
    expect(writes).toEqual([]);
  });
});

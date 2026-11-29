import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import twilio from "twilio";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseEnv } from "@/lib/config/env";
import { conferenceMember } from "@/lib/driver/conference";
import { twilioSetupClient } from "@/lib/provider/twilio/numbers";
import { PHONE_JITTER_BUFFER, memberVerbAttributes } from "./conference";
import { connectTwilio } from "./index";
import { twilioRecordingDownload } from "./recording";
import { twilioHost, twilioRestClient } from "./rest-client";

// `connectTwilio`'s module reaches the pool (pending-receipt normalisation); nothing here touches it.
vi.mock("@/lib/db/client", () => ({ db: {}, sql: {} }));

/**
 * Production set TWILIO_REGION=ie1 and TWILIO_EDGE=dublin for the conference region and the softphone
 * edge, and the twilio library — which reads both names from the process environment itself — sent every engine REST
 * call to api.dublin.ie1.twilio.com with a US1 key. These pin the three regions apart: the REST host is the account
 * region's (CAPE_TWILIO_REGION, api.twilio.com unset) whatever the process environment says, and the media settings
 * arrive only through Cape's own two variables.
 */
const ROOT = path.resolve(__dirname, "../../..");
const ACCOUNT = "AC" + "a".repeat(32), CA = "CA" + "1".repeat(32), CF = "CF" + "3".repeat(32), RE = "RE" + "4".repeat(32);
const base = {
  DATABASE_URL: "postgres://u:p@localhost:5432/db", APP_SECRET: "0123456789abcdef0123456789abcdef", BASE_URL: "https://calls.example.com",
  ORG_NAME: "Codefox", EMAIL_BACKEND: "none", TWILIO_ACCOUNT_SID: ACCOUNT, TWILIO_AUTH_TOKEN: "auth-token",
  TWILIO_API_KEY_SID: "SK" + "0".repeat(32), TWILIO_API_KEY_SECRET: "api-key-secret", TWILIO_TWIML_APP_SID: "AP" + "5".repeat(32),
};

type Sent = { method: string; uri: string; data: Record<string, unknown> | undefined };
/** Every request at the library's HTTP seam — after it has chosen the host — answered here, never sent. */
function capture(): Sent[] {
  const sent: Sent[] = [];
  vi.spyOn(twilio.RequestClient.prototype, "request").mockImplementation((async (opts: { method: string; uri: string; data?: Record<string, unknown> }) => {
    sent.push({ method: opts.method, uri: opts.uri, data: opts.data });
    const p = new URL(opts.uri).pathname;
    const body = p.endsWith("/Participants.json") ? { call_sid: CA }
      : p.includes("/Voice/Countries/") ? { iso_country: "ZA", price_unit: "USD", outbound_prefix_prices: [] }
      : p.endsWith("/IncomingPhoneNumbers.json") ? { incoming_phone_numbers: [], next_page_uri: null }
      : {};
    return { statusCode: opts.method === "delete" ? 204 : opts.method === "post" ? 201 : 200, body: opts.method === "delete" ? "" : JSON.stringify(body), headers: {} };
  }) as never);
  return sent;
}
/** The process environment production had. */
function pollute() {
  vi.stubEnv("TWILIO_REGION", "ie1");
  vi.stubEnv("TWILIO_EDGE", "dublin");
}
const host = (s: Sent) => new URL(s.uri).host;
const originate = { accountSid: ACCOUNT, conferenceSid: CF, to: "+27825550100", from: "+27100000001", label: "leg_aaaaaaaaaaaaaaaa",
  ringTimeoutSeconds: 30, maxSeconds: 3600, purpose: "outbound-customer" as const };

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("20 Oct 2026: unset CAPE_TWILIO_REGION, the REST host is api.twilio.com, whatever the process environment says", () => {
  it("control: a client built without Cape's pin follows TWILIO_REGION / TWILIO_EDGE — the outage", async () => {
    pollute();
    const sent = capture();
    await twilio(base.TWILIO_API_KEY_SID, "secret", { accountSid: ACCOUNT }).calls(CA).fetch();
    expect(host(sent[0])).toBe("api.dublin.ie1.twilio.com");
  });

  it("twilioRestClient names an empty region and edge, which the library reads as 'leave the host alone'", () => {
    pollute();
    const client = twilioRestClient(base.TWILIO_API_KEY_SID, "secret", { accountSid: ACCOUNT });
    expect([client.region, client.edge]).toEqual(["", ""]);
    expect(client.getHostname("api.twilio.com", client.edge, client.region)).toBe("api.twilio.com");
    expect(client.getHostname("pricing.twilio.com", client.edge, client.region)).toBe("pricing.twilio.com");
  });

  it("the engine's clients — mutations, deletes, the price list and the geo permissions — all reach api / pricing / voice.twilio.com", async () => {
    pollute();
    const sent = capture();
    const driver = connectTwilio(parseEnv(base))!;
    await driver.mutations.originateIntoSession(originate);
    await driver.deleteRecording!({ scope: ACCOUNT, id: RE });
    await driver.terminationPrices!("ZA");
    await driver.countryPermission!("ZA");
    expect(sent.map(host)).toEqual(["api.twilio.com", "api.twilio.com", "pricing.twilio.com", "voice.twilio.com"]);
  });

  it("Settings → Provider's setup client reaches api.twilio.com", async () => {
    pollute();
    const sent = capture();
    await twilioSetupClient(parseEnv(base))!.client.incomingPhoneNumbers.list({ limit: 1 });
    expect(sent.map(host)).toEqual(["api.twilio.com"]);
  });

  it("no source file builds a Twilio REST client except through rest-client.ts", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (!["node_modules", ".next"].includes(entry.name)) walk(rel); continue; }
        if (!/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
        if (rel.split(path.sep).join("/") === "lib/driver/twilio/rest-client.ts") continue;
        if (/\btwilio\s*\(|new\s+(twilio\.)?Twilio\s*\(/.test(readFileSync(path.join(ROOT, rel), "utf8"))) offenders.push(rel);
      }
    };
    for (const dir of ["app", "lib", "scripts"]) walk(dir);
    expect(offenders).toEqual([]);
  });
});

/**
 * An account homed in IE1 or AU1 (CAPE_TWILIO_REGION). Twilio's host is `{product}.{edge}.{region}` and a
 * region without its edge goes to US1, so every client names both, and the recording download and the softphone's
 * token follow the same region. The process environment still moves nothing.
 */
describe("20 Nov 2026: CAPE_TWILIO_REGION moves every Twilio host to the account's region", () => {
  it("the host per region: api.twilio.com on us1, api.dublin.ie1 / api.sydney.au1 elsewhere", () => {
    expect(["us1", "ie1", "au1"].map(r => twilioHost(r as "us1"))).toEqual(["api.twilio.com", "api.dublin.ie1.twilio.com", "api.sydney.au1.twilio.com"]);
    expect(twilioHost("ie1", "voice")).toBe("voice.dublin.ie1.twilio.com");
    for (const region of ["ie1", "au1"] as const) {
      const client = twilioRestClient(base.TWILIO_API_KEY_SID, "secret", { accountSid: ACCOUNT }, region);
      expect(client.getHostname("api.twilio.com", client.edge, client.region)).toBe(twilioHost(region));
    }
  });

  it("the engine's clients and the setup client all reach the IE1 hosts, whatever TWILIO_REGION / TWILIO_EDGE say", async () => {
    vi.stubEnv("TWILIO_REGION", "au1");
    vi.stubEnv("TWILIO_EDGE", "sydney");
    const sent = capture();
    const e = parseEnv({ ...base, CAPE_TWILIO_REGION: "ie1" });
    const driver = connectTwilio(e)!;
    await driver.mutations.originateIntoSession(originate);
    await driver.deleteRecording!({ scope: ACCOUNT, id: RE });
    await driver.terminationPrices!("ZA");
    await driver.countryPermission!("ZA");
    await twilioSetupClient(e)!.client.incomingPhoneNumbers.list({ limit: 1 });
    expect(sent.map(host)).toEqual(["api.dublin.ie1.twilio.com", "api.dublin.ie1.twilio.com", "pricing.dublin.ie1.twilio.com",
      "voice.dublin.ie1.twilio.com", "api.dublin.ie1.twilio.com"]);
  });

  it("the recording download goes to the region's API host, and never anywhere else", async () => {
    const urls: string[] = [];
    const download = async (url: string) => { urls.push(url); return { status: 200, body: Buffer.alloc(0) }; };
    await twilioRecordingDownload({ apiKeySid: "SK1", apiKeySecret: "s", download })({ scope: ACCOUNT, id: RE }, 2);
    await twilioRecordingDownload({ apiKeySid: "SK1", apiKeySecret: "s", region: "au1", download })({ scope: ACCOUNT, id: RE }, 1);
    expect(urls.map(u => new URL(u).host)).toEqual(["api.twilio.com", "api.sydney.au1.twilio.com"]);
    expect(urls[1]).toBe(`https://api.sydney.au1.twilio.com/2010-04-01/Accounts/${ACCOUNT}/Recordings/${RE}.wav?RequestedChannels=1`);
  });

  it("the softphone's token names a region other than us1 (the JWT header's twr), and none on us1", async () => {
    const header = async (raw: Record<string, string>) => {
      const { token } = await connectTwilio(parseEnv(raw))!.deviceCredentials!.mint({ agentSessionId: "ags_1", purpose: "call" });
      return JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString()) as { twr?: string };
    };
    expect((await header({ ...base, CAPE_TWILIO_REGION: "ie1" })).twr).toBe("ie1");
    expect((await header(base)).twr).toBeUndefined();
    expect((await header({ ...base, CAPE_TWILIO_REGION: "us1" })).twr).toBeUndefined();
  });
});

describe("the conference region and the browser edge come from Cape's own variables", () => {
  it("CAPE_TWILIO_CONFERENCE_REGION is the engine's region, <Conference region> and the participant's Region — on api.twilio.com", async () => {
    pollute();
    const sent = capture();
    const driver = connectTwilio(parseEnv({ ...base, CAPE_TWILIO_CONFERENCE_REGION: "ie1" }))!;
    // lib/engine/main.ts commits `driver.region` into every plan's members; the TwiML spells them with memberVerbAttributes.
    expect(driver.region).toBe("ie1");
    const member = conferenceMember({ role: "customer", preAdmitted: true, label: "leg_a", baseUrl: base.BASE_URL, region: driver.region });
    expect(memberVerbAttributes(member, { jitterBufferSize: PHONE_JITTER_BUFFER }).region).toBe("ie1");
    await driver.mutations.originateIntoSession(originate);
    expect(sent[0].data).toMatchObject({ Region: "ie1" });
    expect(host(sent[0])).toBe("api.twilio.com");
  });

  it("unset, nothing names a region: Twilio's own default", async () => {
    const sent = capture();
    const driver = connectTwilio(parseEnv(base))!;
    expect(driver.region).toBeNull();
    expect(memberVerbAttributes(conferenceMember({ role: "customer", preAdmitted: true, label: "leg_a", baseUrl: base.BASE_URL, region: driver.region }), { jitterBufferSize: PHONE_JITTER_BUFFER }))
      .not.toHaveProperty("region");
    await driver.mutations.originateIntoSession(originate);
    expect(sent[0].data).not.toHaveProperty("Region");
  });

  it("CAPE_TWILIO_SDK_EDGE is the softphone token's edge (the console hands it to the Device: app/console/softphone/twilio.test.ts)", async () => {
    const mint = async (raw: Record<string, string>) => connectTwilio(parseEnv(raw))!.deviceCredentials!.mint({ agentSessionId: "ags_1", purpose: "call" });
    expect((await mint({ ...base, CAPE_TWILIO_SDK_EDGE: "dublin" })).edge).toBe("dublin");
    expect((await mint(base)).edge).toBeNull();
  });
});

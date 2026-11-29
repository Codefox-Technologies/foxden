import { describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { parseEnv, peopleAdminUrl, telnyxAccountSid, telnyxCredentials, twilioCredentials } from "./env";

const base = {
  DATABASE_URL: "postgres://u:p@localhost:5432/db",
  APP_SECRET: "0123456789abcdef0123456789abcdef",
  BASE_URL: "https://calls.example.com",
  ORG_NAME: "Codefox",
  EMAIL_BACKEND: "none",
};

const TWILIO = {
  TWILIO_ACCOUNT_SID: "ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  TWILIO_AUTH_TOKEN: "auth-token",
  TWILIO_API_KEY_SID: "SKxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  TWILIO_API_KEY_SECRET: "api-key-secret",
};

const TELNYX = {
  TELNYX_API_KEY: "KEY-test",
  TELNYX_PUBLIC_KEY: Buffer.from(generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64"),
  TELNYX_TEXML_APP_ID: "1234567890",
  TELNYX_CONNECTION_ID: "9876543210",
};

const ACCOUNT = "0c5f1e2a-7d3b-4c8e-9a16-5b2f4e8d7c01";

describe("env", () => {
  it("deleting the provider's recording copies: unset is the driver's default (the founder's ruling of 7 Oct — after-import where the driver can delete); off and after-import are explicit; nothing else is accepted", () => {
    expect(parseEnv(base).CAPE_PROVIDER_RECORDING_DELETE).toBeUndefined();
    expect(parseEnv({ ...base, CAPE_PROVIDER_RECORDING_DELETE: "off" }).CAPE_PROVIDER_RECORDING_DELETE).toBe("off");
    expect(parseEnv({ ...base, CAPE_PROVIDER_RECORDING_DELETE: "after-import" }).CAPE_PROVIDER_RECORDING_DELETE).toBe("after-import");
    for (const value of ["on", "true", "1", "immediately"]) expect(() => parseEnv({ ...base, CAPE_PROVIDER_RECORDING_DELETE: value })).toThrow(/CAPE_PROVIDER_RECORDING_DELETE/);
  });
  it("rejects a short APP_SECRET", () => {
    expect(() => parseEnv({ ...base, APP_SECRET: "short" })).toThrow(/APP_SECRET/);
  });
  it("refuses the documented placeholder secret", () => {
    expect(() =>
      parseEnv({ ...base, APP_SECRET: "change-me-to-at-least-32-random-characters", NODE_ENV: "production" }),
    ).toThrow(/placeholder/);
  });
  it("requires SMTP_URL when EMAIL_BACKEND=smtp", () => {
    expect(() => parseEnv({ ...base, EMAIL_BACKEND: "smtp" })).toThrow(/SMTP_URL/);
  });
  it("strips a trailing slash from BASE_URL", () => {
    expect(parseEnv({ ...base, BASE_URL: "https://calls.example.com/" }).BASE_URL).toBe("https://calls.example.com");
  });
  it("GIT_SHA is optional and passes through when set", () => {
    expect(parseEnv(base).GIT_SHA).toBeUndefined();
    expect(parseEnv({ ...base, GIT_SHA: "abc123" }).GIT_SHA).toBe("abc123");
  });

  it("CAPE_TWILIO_API_BASE is loopback-only and refused in production", () => {
    expect(parseEnv({ ...base, CAPE_TWILIO_API_BASE: "http://127.0.0.1:3499" }).CAPE_TWILIO_API_BASE).toBe("http://127.0.0.1:3499");
    expect(() => parseEnv({ ...base, CAPE_TWILIO_API_BASE: "http://127.0.0.1:3499", NODE_ENV: "production" })).toThrow(/experiment seam/);
    expect(() => parseEnv({ ...base, CAPE_TWILIO_API_BASE: "https://evil.example.com" })).toThrow(/experiment seam/);
  });

  describe("the Twilio driver", () => {
    // The point of the all-or-none rule: three of the four leaves a driver that
    // can either originate or verify but not both, and it would fail at the
    // first real call rather than at boot.
    it("is all four or none", () => {
      for (const key of Object.keys(TWILIO)) {
        expect(() => parseEnv({ ...base, [key]: TWILIO[key as keyof typeof TWILIO] })).toThrow(/TWILIO/);
      }
      expect(() => parseEnv({ ...base, ...TWILIO })).not.toThrow();
    });

    // `06` r2 EXP-1: every default is the refusing answer. An instance nobody
    // gave credentials to has NO driver — it does not fall back to one.
    it("is null when nothing is configured", () => {
      expect(twilioCredentials(parseEnv(base))).toBeNull();
    });

    it("reports the browser edge and the conference region as null rather than guessing a default", () => {
      const creds = twilioCredentials(parseEnv({ ...base, ...TWILIO }));
      expect(creds).not.toBeNull();
      expect(creds!.sdkEdge).toBeNull();
      expect(creds!.conferenceRegion).toBeNull();
    });

    it("carries the browser edge and the conference region from Cape's own variables", () => {
      const creds = twilioCredentials(parseEnv({ ...base, ...TWILIO, CAPE_TWILIO_SDK_EDGE: "dublin", CAPE_TWILIO_CONFERENCE_REGION: "ie1" }));
      expect(creds).toMatchObject({ sdkEdge: "dublin", conferenceRegion: "ie1" });
    });

    it("accepts only Twilio's documented conference regions and public browser edges", () => {
      for (const region of ["us1", "ie1", "de1", "sg1", "br1", "au1", "jp1"])
        expect(parseEnv({ ...base, ...TWILIO, CAPE_TWILIO_CONFERENCE_REGION: region }).CAPE_TWILIO_CONFERENCE_REGION).toBe(region);
      for (const edge of ["ashburn", "dublin", "frankfurt", "singapore", "sydney", "tokyo", "sao-paulo", "umatilla", "roaming"])
        expect(parseEnv({ ...base, ...TWILIO, CAPE_TWILIO_SDK_EDGE: edge }).CAPE_TWILIO_SDK_EDGE).toBe(edge);
      // An edge is not a region and a region is not an edge — the mix-up this split exists to stop — and Africa has neither.
      for (const region of ["dublin", "za1", "IE1", "eu-west-1"])
        expect(() => parseEnv({ ...base, ...TWILIO, CAPE_TWILIO_CONFERENCE_REGION: region })).toThrow(/CAPE_TWILIO_CONFERENCE_REGION/);
      for (const edge of ["ie1", "johannesburg", "Dublin", "ashburn-ix"])
        expect(() => parseEnv({ ...base, ...TWILIO, CAPE_TWILIO_SDK_EDGE: edge })).toThrow(/CAPE_TWILIO_SDK_EDGE/);
      expect(twilioCredentials(parseEnv({ ...base, ...TWILIO, CAPE_TWILIO_CONFERENCE_REGION: "", CAPE_TWILIO_SDK_EDGE: "" })))
        .toMatchObject({ sdkEdge: null, conferenceRegion: null });
    });

    it("CAPE_TWILIO_REGION is the account's region: us1 unset or blank, ie1 or au1 when set, nothing else", () => {
      expect(twilioCredentials(parseEnv({ ...base, ...TWILIO }))!.region).toBe("us1");
      expect(twilioCredentials(parseEnv({ ...base, ...TWILIO, CAPE_TWILIO_REGION: "" }))!.region).toBe("us1");
      for (const region of ["us1", "ie1", "au1"]) expect(twilioCredentials(parseEnv({ ...base, ...TWILIO, CAPE_TWILIO_REGION: region }))!.region).toBe(region);
      // de1, jp1 and the rest process in US1 (Twilio's legacy regions); an edge is not a region.
      for (const region of ["de1", "jp1", "dublin", "IE1"]) expect(() => parseEnv({ ...base, ...TWILIO, CAPE_TWILIO_REGION: region })).toThrow(/CAPE_TWILIO_REGION/);
    });

    it("refuses TWILIO_REGION and TWILIO_EDGE at boot, naming what replaces each", () => {
      expect(() => parseEnv({ ...base, ...TWILIO, TWILIO_REGION: "ie1" })).toThrow(/TWILIO_REGION is no longer accepted.*CAPE_TWILIO_CONFERENCE_REGION/);
      expect(() => parseEnv({ ...base, ...TWILIO, TWILIO_EDGE: "dublin" })).toThrow(/TWILIO_EDGE is no longer accepted.*CAPE_TWILIO_SDK_EDGE/);
      expect(() => parseEnv({ ...base, TWILIO_REGION: "us1" })).toThrow(/TWILIO_REGION is no longer accepted/);
      expect(() => parseEnv({ ...base, ...TWILIO, TWILIO_REGION: "", TWILIO_EDGE: "" })).not.toThrow();
    });

    it("refuses a SID that is not one", () => {
      expect(() => parseEnv({ ...base, ...TWILIO, TWILIO_ACCOUNT_SID: "not-a-sid" })).toThrow();
      expect(() => parseEnv({ ...base, ...TWILIO, TWILIO_API_KEY_SID: "ACisnotanapikey" })).toThrow();
    });
  });

  describe("CAPE_VOICE_DRIVER (driver slice 0)", () => {
    it("defaults to twilio, blank included", () => {
      expect(parseEnv(base).CAPE_VOICE_DRIVER).toBe("twilio");
      expect(parseEnv({ ...base, CAPE_VOICE_DRIVER: "" }).CAPE_VOICE_DRIVER).toBe("twilio");
      expect(parseEnv({ ...base, CAPE_VOICE_DRIVER: "twilio" }).CAPE_VOICE_DRIVER).toBe("twilio");
    });
    it("stage 6 B1: telnyx with no TELNYX_* at all starts — its account is the one saved in Settings → Provider (lib/config/provider.ts)", () => {
      expect(parseEnv({ ...base, CAPE_VOICE_DRIVER: "telnyx" }).CAPE_VOICE_DRIVER).toBe("telnyx");
    });
    it("slice 2 / stage 6 B1: any TELNYX_* makes the environment the source, so a partial set refuses telnyx at startup, saying which", () => {
      expect(() => parseEnv({ ...base, CAPE_VOICE_DRIVER: "telnyx", TELNYX_ACCOUNT_SID: ACCOUNT })).toThrow(/CAPE_VOICE_DRIVER=telnyx needs .*TELNYX_ACCOUNT_SID/);
    });
    it("refuses an unknown driver", () => {
      expect(() => parseEnv({ ...base, CAPE_VOICE_DRIVER: "asterisk" })).toThrow();
    });
    it("slice 2: the four intake credentials alone are not enough to run on telnyx — the engine binds under the account id", () => {
      expect(() => parseEnv({ ...base, ...TELNYX, CAPE_VOICE_DRIVER: "telnyx" })).toThrow(/TELNYX_ACCOUNT_SID/);
    });
    it("slice 2: runs on telnyx with all five, and the account id is read back", () => {
      const e = parseEnv({ ...base, ...TELNYX, TELNYX_ACCOUNT_SID: ACCOUNT, CAPE_VOICE_DRIVER: "telnyx" });
      expect(e.CAPE_VOICE_DRIVER).toBe("telnyx");
      expect(telnyxAccountSid(e)).toBe(ACCOUNT);
      expect(telnyxAccountSid(parseEnv({ ...base, ...TELNYX }))).toBeNull();
    });
    it("slice 2: refuses an account id that is not a UUID", () => {
      expect(() => parseEnv({ ...base, ...TELNYX, TELNYX_ACCOUNT_SID: "AC" + "0".repeat(32) })).toThrow(/TELNYX_ACCOUNT_SID/);
    });
    it("CAPE_TELNYX_API_BASE is loopback-only and refused in production", () => {
      expect(parseEnv({ ...base, CAPE_TELNYX_API_BASE: "http://127.0.0.1:3498" }).CAPE_TELNYX_API_BASE).toBe("http://127.0.0.1:3498");
      expect(() => parseEnv({ ...base, CAPE_TELNYX_API_BASE: "http://127.0.0.1:3498", NODE_ENV: "production" })).toThrow(/test seam/);
      expect(() => parseEnv({ ...base, CAPE_TELNYX_API_BASE: "https://api.telnyx.com" })).toThrow(/test seam/);
    });
    it("7 Oct 2026: CAPE_TELNYX_HOLD_MEDIA is refused at boot — a Media Storage URL is not a HoldUrl Telnyx can fetch", () => {
      expect(() => parseEnv({ ...base, ...TELNYX, TELNYX_ACCOUNT_SID: ACCOUNT, CAPE_VOICE_DRIVER: "telnyx", CAPE_TELNYX_HOLD_MEDIA: "cape-hold.xml" }))
        .toThrow(/CAPE_TELNYX_HOLD_MEDIA is no longer accepted/);
      expect(parseEnv({ ...base, ...TELNYX, TELNYX_ACCOUNT_SID: ACCOUNT, CAPE_VOICE_DRIVER: "telnyx" }).CAPE_TELNYX_HOLD_MEDIA).toBeUndefined();
    });
  });

  describe("Telnyx driver (slice 1)", () => {
    it("is unconfigured when all four are absent, and leaves Twilio alone", () => {
      const e = parseEnv({ ...base, ...TWILIO });
      expect(telnyxCredentials(e)).toBeNull();
      expect(twilioCredentials(e)).not.toBeNull();
    });
    it("is configured with all four", () => {
      expect(telnyxCredentials(parseEnv({ ...base, ...TELNYX }))).toEqual({ apiKey: TELNYX.TELNYX_API_KEY, publicKey: TELNYX.TELNYX_PUBLIC_KEY,
        texmlAppId: TELNYX.TELNYX_TEXML_APP_ID, connectionId: TELNYX.TELNYX_CONNECTION_ID });
    });
    it.each(Object.keys(TELNYX))("refuses a partial set: %s missing", (missing) => {
      const partial: Record<string, string> = { ...base, ...TELNYX };
      delete partial[missing];
      expect(() => parseEnv(partial)).toThrow(/must be set together/);
    });
    it.each(["not-base64!", Buffer.alloc(31).toString("base64"), Buffer.alloc(32).toString("base64url").slice(0, 43)])(
      "refuses a public key that is not 32 bytes of base64: %j", (key) => {
        expect(() => parseEnv({ ...base, ...TELNYX, TELNYX_PUBLIC_KEY: key })).toThrow(/Ed25519 public key/);
      });
  });

  it("security M11: the Fennec and Admin origins must be https in production, unless they are this box's loopback", () => {
    for (const key of ["FENNEC_ORIGIN", "CODEFOX_AUTH_ORIGIN"] as const) {
      const pair = key === "CODEFOX_AUTH_ORIGIN" ? { CODEFOX_AUTH_FEED_SECRET: "feed-secret-0123456789abcdef0123456789abcdef" } : {};
      expect(() => parseEnv({ ...base, ...pair, NODE_ENV: "production", [key]: "http://crm.example.com" })).toThrow(new RegExp(key));
      expect(parseEnv({ ...base, ...pair, NODE_ENV: "production", [key]: "https://crm.example.com" })[key]).toBe("https://crm.example.com");
      expect(parseEnv({ ...base, ...pair, NODE_ENV: "production", [key]: "http://127.0.0.1:3400" })[key]).toBe("http://127.0.0.1:3400");
      expect(parseEnv({ ...base, ...pair, [key]: "http://crm.example.com" })[key]).toBe("http://crm.example.com");
    }
  });
  it("security M11: OUTBOUND_ALLOW_PRIVATE is not a setting (nothing read it; it read like an SSRF bypass)", () => {
    expect(parseEnv({ ...base, OUTBOUND_ALLOW_PRIVATE: "1" })).not.toHaveProperty("OUTBOUND_ALLOW_PRIVATE");
  });
  it("21 Oct 2026: CAPE_LLM_GATEWAY is retired — an old .env that still sets it boots, with or without the feed pair, and nothing reads it", () => {
    const pair = { CODEFOX_AUTH_ORIGIN: "https://admin.example.com", CODEFOX_AUTH_FEED_SECRET: "feed-secret-0123456789abcdef0123456789abcdef" };
    for (const old of [{ ...pair, CAPE_LLM_GATEWAY: "on" }, { CAPE_LLM_GATEWAY: "on" }, { CAPE_LLM_GATEWAY: "true" }])
      expect(parseEnv({ ...base, ...old })).not.toHaveProperty("CAPE_LLM_GATEWAY");
  });
});

describe("PEOPLE_MANAGED_BY", () => {
  const ADMIN = { CODEFOX_AUTH_ISSUER: "https://admin.example.com", CODEFOX_AUTH_ORIGIN: "https://admin.example.com",
    CODEFOX_AUTH_FEED_SECRET: "feed-secret-0123456789abcdef0123456789abcdef", ACCESS_ENFORCEMENT: "enforce" };
  it("blank or unset is `cape`: Settings → People as before, with no Admin page to name, connected or not", () => {
    expect(parseEnv(base).PEOPLE_MANAGED_BY).toBe("cape");
    expect(parseEnv({ ...base, PEOPLE_MANAGED_BY: "" }).PEOPLE_MANAGED_BY).toBe("cape");
    expect(peopleAdminUrl(parseEnv({ ...base, ...ADMIN }))).toBeNull();
    expect(peopleAdminUrl(parseEnv({ ...base, ...ADMIN, PEOPLE_MANAGED_BY: "cape" }))).toBeNull();
  });
  it("`admin` with Codefox Admin connected names its People page, from the origin or the apex", () => {
    expect(peopleAdminUrl(parseEnv({ ...base, ...ADMIN, PEOPLE_MANAGED_BY: "admin" }))).toBe("https://admin.example.com/people");
    const { CODEFOX_AUTH_ORIGIN: _, ...viaApex } = ADMIN;
    expect(peopleAdminUrl(parseEnv({ ...base, ...viaApex, CODEFOX_APEX: "example.test", PEOPLE_MANAGED_BY: "admin" })))
      .toBe("https://admin.example.test/people");
  });
  it("`admin` refuses the boot without sign-in through Admin, the feed and enforcement, saying which", () => {
    expect(() => parseEnv({ ...base, PEOPLE_MANAGED_BY: "admin" })).toThrow(
      /PEOPLE_MANAGED_BY=admin needs Codefox Admin connected; set CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN \(or CODEFOX_APEX\), CODEFOX_AUTH_FEED_SECRET, ACCESS_ENFORCEMENT=enforce/);
    expect(() => parseEnv({ ...base, ...ADMIN, ACCESS_ENFORCEMENT: "shadow", PEOPLE_MANAGED_BY: "admin" })).toThrow(/ACCESS_ENFORCEMENT=enforce/);
    const { CODEFOX_AUTH_ISSUER: _, ...noIssuer } = ADMIN;
    expect(() => parseEnv({ ...base, ...noIssuer, PEOPLE_MANAGED_BY: "admin" })).toThrow(/set CODEFOX_AUTH_ISSUER/);
  });
  it("refuses any other word", () => {
    for (const word of ["Admin", "fennec", "true"]) expect(() => parseEnv({ ...base, ...ADMIN, PEOPLE_MANAGED_BY: word })).toThrow(/PEOPLE_MANAGED_BY/);
  });
});

import { describe, expect, it, vi } from "vitest";
import { parseEnv } from "@/lib/config/env";
import type { ProviderConfig } from "@/lib/config/provider";
import { providerUnconfigured, unconfiguredWords } from "./unconfigured";

vi.mock("@/lib/db/client", () => ({ db: {}, sql: {} }));

const base = { DATABASE_URL: "postgres://cape_app:x@db:5432/cape", APP_SECRET: "a".repeat(64), BASE_URL: "https://calls.example.com", ORG_NAME: "Example" };
const twilio = { TWILIO_ACCOUNT_SID: `AC${"0".repeat(32)}`, TWILIO_AUTH_TOKEN: "token", TWILIO_API_KEY_SID: `SK${"0".repeat(32)}`, TWILIO_API_KEY_SECRET: "secret" };
const none: ProviderConfig = { source: "none", credentials: null, accountSid: null, generation: null };

describe("an engine with no phone account starts with dispatch closed, on either driver", () => {
  it("20 Oct 2026: Twilio with none of its four keys idles (a fresh install's first `docker compose up`), not crash-loops", () => {
    expect(providerUnconfigured(parseEnv({ ...base, CAPE_VOICE_DRIVER: "twilio" }), null)).toBe(true);
    expect(providerUnconfigured(parseEnv(base), null)).toBe(true); // twilio is the default
  });
  it("Twilio with its four keys binds as before", () => {
    expect(providerUnconfigured(parseEnv({ ...base, ...twilio }), null)).toBe(false);
  });
  it("review F2 I7: which provider configs: none at all, or a saved one not yet complete, never an environment's; on Twilio, none of its four keys", () => {
    const complete = { source: "db", credentials: { apiKey: "k", publicKey: "p", texmlAppId: "a", connectionId: "c" }, accountSid: "acct", generation: 1 } as const;
    expect(providerUnconfigured({ CAPE_VOICE_DRIVER: "telnyx" }, none)).toBe(true);
    expect(providerUnconfigured({ CAPE_VOICE_DRIVER: "telnyx" }, { source: "db", credentials: null, accountSid: "acct", generation: 1 })).toBe(true);
    expect(providerUnconfigured({ CAPE_VOICE_DRIVER: "telnyx" }, complete)).toBe(false);
    expect(providerUnconfigured({ CAPE_VOICE_DRIVER: "telnyx" }, { source: "env", credentials: null, accountSid: null, generation: null })).toBe(false);
    expect(providerUnconfigured({ CAPE_VOICE_DRIVER: "twilio" }, null)).toBe(true);
    expect(providerUnconfigured({ CAPE_VOICE_DRIVER: "twilio", TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", TWILIO_API_KEY_SID: "SK1", TWILIO_API_KEY_SECRET: "s" }, null)).toBe(false);
  });
  it("Telnyx: idles with no account saved, binds with one in the environment (unchanged)", () => {
    expect(providerUnconfigured(parseEnv({ ...base, CAPE_VOICE_DRIVER: "telnyx" }), none)).toBe(true);
    expect(providerUnconfigured(parseEnv({ ...base, CAPE_VOICE_DRIVER: "telnyx" }), null)).toBe(false);
  });
  it("says what to do on each driver: Twilio's keys are the environment's, Telnyx's account is saved in Settings → Provider", () => {
    const words = unconfiguredWords(parseEnv(base));
    for (const key of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_API_KEY_SID", "TWILIO_API_KEY_SECRET", "docker compose up -d"]) expect(words).toContain(key);
    expect(words).not.toMatch(/Telnyx|Settings → Provider/);
    expect(unconfiguredWords(parseEnv({ ...base, CAPE_VOICE_DRIVER: "telnyx" }))).toContain("Settings → Provider");
  });
});

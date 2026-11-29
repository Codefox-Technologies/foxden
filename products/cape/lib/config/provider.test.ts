import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";
import { envManagesTelnyx, providerBox, PROVIDER_BOX_SALT, providerConfigPending, ProviderCredentialsUnreadable, resolveProvider, type ProviderRow } from "./provider";

const base = { DATABASE_URL: "postgres://u:p@localhost:5432/db", APP_SECRET: "0123456789abcdef0123456789abcdef", BASE_URL: "https://calls.example.com",
  ORG_NAME: "Codefox", EMAIL_BACKEND: "none", CAPE_VOICE_DRIVER: "telnyx" };
const ACCOUNT = "0c5f1e2a-7d3b-4c8e-9a16-5b2f4e8d7c01";
const publicKey = () => Buffer.from(generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64");
const ENV_SET = { TELNYX_API_KEY: "KEY-from-env", TELNYX_PUBLIC_KEY: publicKey(), TELNYX_TEXML_APP_ID: "111", TELNYX_CONNECTION_ID: "222", TELNYX_ACCOUNT_SID: ACCOUNT };
const box = providerBox(base.APP_SECRET);
const row = (patch: Partial<ProviderRow> = {}): ProviderRow => ({ id: "provider", driver: "telnyx", apiKeyBox: box.encryptSecret("KEY-from-db"), apiKeyHint: "m-db",
  publicKey: publicKey(), accountSid: "9d0f3c1e-1111-4c8e-9a16-5b2f4e8d7c02", texmlAppId: "333", connectionId: "444", outboundProfileId: null, configGeneration: 3,
  boundGeneration: 3, boundAt: new Date(), verifiedAt: new Date(), updatedBy: "usr_1", updatedAt: new Date(), createdAt: new Date(), ...patch });

describe("the provider credentials box (stage 6 B1)", () => {
  it("is AES-GCM under a key from APP_SECRET with the plan's salt: it round-trips, and the sealed form carries no plaintext", () => {
    expect(PROVIDER_BOX_SALT).toBe("cape/provider-credentials/v1");
    const sealed = box.encryptSecret("KEY0123456789secret");
    expect(sealed).toMatch(/^v1:/);
    expect(sealed).not.toContain("secret");
    expect(box.decryptSecret(sealed)).toBe("KEY0123456789secret");
  });
  it("refuses a tampered box, and one sealed under another APP_SECRET", () => {
    const sealed = box.encryptSecret("KEY0123456789secret");
    const parts = sealed.split(":");
    const ct = Buffer.from(parts[3], "base64"); ct[0] ^= 1;
    expect(() => box.decryptSecret([parts[0], parts[1], parts[2], ct.toString("base64")].join(":"))).toThrow();
    expect(() => providerBox("another-app-secret-another-app-secret").decryptSecret(sealed)).toThrow();
  });
});

describe("one source, never merged (stage 6 B1)", () => {
  it("any TELNYX_* in the environment makes it the source — the saved account is not read, even where the environment lacks a value", () => {
    const e = parseEnv({ ...base, ...ENV_SET });
    expect(envManagesTelnyx(e)).toBe(true);
    expect(resolveProvider(e, row(), box)).toEqual({ source: "env", accountSid: ACCOUNT, generation: null,
      credentials: { apiKey: "KEY-from-env", publicKey: ENV_SET.TELNYX_PUBLIC_KEY, texmlAppId: "111", connectionId: "222" } });
    // An intake-only instance on Twilio with only the account id set: still the environment's, with no credentials — never the row's key.
    const sidOnly = parseEnv({ ...base, CAPE_VOICE_DRIVER: "twilio", TELNYX_ACCOUNT_SID: ACCOUNT });
    expect(envManagesTelnyx(sidOnly)).toBe(true);
    expect(resolveProvider(sidOnly, row(), box)).toEqual({ source: "env", credentials: null, accountSid: ACCOUNT, generation: null });
  });
  it("no TELNYX_* in the environment: the saved row, opened; the engine's set is complete only once the app and the connection are chosen", () => {
    const e = parseEnv(base);
    expect(envManagesTelnyx(e)).toBe(false);
    const r = row();
    expect(resolveProvider(e, r, box)).toEqual({ source: "db", accountSid: r.accountSid, generation: 3,
      credentials: { apiKey: "KEY-from-db", publicKey: r.publicKey, texmlAppId: "333", connectionId: "444" } });
    expect(resolveProvider(e, row({ connectionId: null }), box)).toMatchObject({ source: "db", credentials: null, accountSid: r.accountSid });
    expect(resolveProvider(e, null, box)).toEqual({ source: "none", credentials: null, accountSid: null, generation: null });
  });
  it("a box that no longer opens (APP_SECRET changed) is refused by name, not treated as no account", () => {
    const e = parseEnv(base);
    const sealedElsewhere = providerBox("another-app-secret-another-app-secret").encryptSecret("KEY");
    expect(() => resolveProvider(e, row({ apiKeyBox: sealedElsewhere }), box)).toThrow(ProviderCredentialsUnreadable);
    expect(() => resolveProvider(e, row({ apiKeyBox: sealedElsewhere }), box)).toThrow("provider_credentials_unreadable");
  });
  it("pending: saved after the engine last bound — only for the saved account", () => {
    expect(providerConfigPending(row({ configGeneration: 4, boundGeneration: 3 }))).toBe(true);
    expect(providerConfigPending(row({ configGeneration: 4, boundGeneration: null }))).toBe(true);
    expect(providerConfigPending(row({ configGeneration: 4, boundGeneration: 4 }))).toBe(false);
    expect(providerConfigPending(null)).toBe(false);
  });
});

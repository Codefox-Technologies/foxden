import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { parseEnv } from "@/lib/config/env";
import { connectTelnyx } from "@/lib/driver/telnyx";
import { connectTwilio } from "@/lib/driver/twilio";
import { providerCopyDeletion } from "./provider-copy";

vi.mock("@/lib/db/client", () => ({ db: {}, sql: {} }));

/** An instance with both drivers' credentials and nothing set for the provider's copy (as the integration env). */
const publicKey = Buffer.from(generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64");
const e = parseEnv({ DATABASE_URL: "postgres://cape_app:x@db:5432/cape", APP_SECRET: "a".repeat(64), BASE_URL: "https://calls.example.com", ORG_NAME: "Example",
  TWILIO_ACCOUNT_SID: `AC${"0".repeat(32)}`, TWILIO_AUTH_TOKEN: "token", TWILIO_API_KEY_SID: `SK${"0".repeat(32)}`, TWILIO_API_KEY_SECRET: "secret",
  TELNYX_API_KEY: "key", TELNYX_PUBLIC_KEY: publicKey, TELNYX_TEXML_APP_ID: "1234567890", TELNYX_CONNECTION_ID: "9876543210",
  TELNYX_ACCOUNT_SID: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" });

describe("the provider's copy of a recording (DR §6 question 8), behind CAPE_PROVIDER_RECORDING_DELETE", () => {
  it("the founder's ruling of 7 Oct: on by default (after-import) where the driver can delete: Telnyx, and Twilio since Twilio parity; an explicit off turns it off; a driver that cannot delete refuses an explicit after-import at boot", () => {
    expect(e.CAPE_PROVIDER_RECORDING_DELETE).toBeUndefined(); // this instance sets nothing
    const telnyx = connectTelnyx(e)!.deleteRecording;
    expect(connectTwilio(e)?.deleteRecording).toBeTypeOf("function");
    expect(telnyx).toBeTypeOf("function");
    expect(providerCopyDeletion(undefined, telnyx)).toBe(telnyx);
    expect(providerCopyDeletion("after-import", telnyx)).toBe(telnyx);
    expect(providerCopyDeletion("off", telnyx)).toBeUndefined();
    expect(providerCopyDeletion(undefined, undefined)).toBeUndefined();
    expect(providerCopyDeletion("off", undefined)).toBeUndefined();
    expect(() => providerCopyDeletion("after-import", undefined)).toThrow("provider_recording_delete_unsupported");
  });
});

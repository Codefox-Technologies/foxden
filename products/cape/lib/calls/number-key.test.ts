import { createHmac, hkdfSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { numberKey } from "./number-key";

const SECRET = "cape-unit-test-secret-0000000000000000";

describe("the keyed lookup of a caller's number (02 PD-4)", () => {
  it("is HMAC-SHA256 of the E.164 under a per-tenant key derived with HKDF from APP_SECRET", () => {
    const key = Buffer.from(hkdfSync("sha256", SECRET, "cape/caller-number-key/v1", "tnt_a", 32));
    expect(numberKey(SECRET, "tnt_a", "+27825550123")).toEqual(createHmac("sha256", key).update("+27825550123").digest());
  });

  it("is stable for the same tenant and number, and 32 bytes", () => {
    expect(numberKey(SECRET, "tnt_a", "+27825550123")).toEqual(numberKey(SECRET, "tnt_a", "+27825550123"));
    expect(numberKey(SECRET, "tnt_a", "+27825550123")).toHaveLength(32);
  });

  it("differs per tenant, per number and per secret", () => {
    const base = numberKey(SECRET, "tnt_a", "+27825550123");
    expect(numberKey(SECRET, "tnt_b", "+27825550123")).not.toEqual(base);
    expect(numberKey(SECRET, "tnt_a", "+27825550124")).not.toEqual(base);
    expect(numberKey(SECRET.replace(/0$/, "1"), "tnt_a", "+27825550123")).not.toEqual(base);
  });

  it("refuses a short secret and a value that is not E.164", () => {
    expect(() => numberKey("short", "tnt_a", "+27825550123")).toThrow("caller_number_key_secret_missing");
    expect(() => numberKey(SECRET, "tnt_a", "0825550123")).toThrow("caller_number_key_not_e164");
  });
});

import { describe, expect, it } from "vitest";
import { base32Decode, generateTotp, isTotpKey, parseTotpKey, totpAt } from "./totp.js";

describe("base32Decode", () => {
  it("decodes RFC 4648 test vectors, ignoring case, spaces and padding", () => {
    expect(base32Decode("MFRGG===")?.toString()).toBe("abc");
    expect(base32Decode("m f r g g")?.toString()).toBe("abc");
    expect(base32Decode("JBSWY3DPEHPK3PXP")?.toString("hex")).toBe("48656c6c6f21deadbeef");
  });

  it("rejects non-base32 input", () => {
    expect(base32Decode("not base32! (0, 1, 8, 9)")).toBeNull();
    expect(base32Decode("")).toBeNull();
  });
});

describe("totpAt — RFC 6238 SHA-1 test vectors", () => {
  // The RFC's seed "12345678901234567890" is base32 GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ.
  const params = { secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", digits: 8, periodSec: 30, algorithm: "SHA1" as const };
  it("matches the published codes", () => {
    expect(totpAt(params, 59_000)).toBe("94287082");
    expect(totpAt(params, 1_111_111_109_000)).toBe("07081804");
    expect(totpAt(params, 1_234_567_890_000)).toBe("89005924");
    expect(totpAt(params, 2_000_000_000_000)).toBe("69279037");
  });
  it("skewSteps shifts the window by whole periods", () => {
    expect(totpAt(params, 59_000, 1)).toBe(totpAt(params, 59_000 + 30_000));
  });
});

describe("parseTotpKey", () => {
  it("accepts a bare base32 key and defaults to 6 digits / 30s / SHA1", () => {
    const p = parseTotpKey("JBSW Y3DP EHPK 3PXP");
    expect(p).toMatchObject({ digits: 6, periodSec: 30, algorithm: "SHA1" });
    expect(p?.secret).toBe("JBSWY3DPEHPK3PXP");
  });

  it("reads secret, digits, period and algorithm out of an otpauth URI", () => {
    const p = parseTotpKey("otpauth://totp/Arctic:bot@x.com?secret=JBSWY3DPEHPK3PXP&digits=8&period=60&algorithm=SHA256&issuer=Arctic");
    expect(p).toMatchObject({ secret: "JBSWY3DPEHPK3PXP", digits: 8, periodSec: 60, algorithm: "SHA256" });
  });

  it("rejects a password typed into the box, an hotp URI, and odd parameters", () => {
    expect(parseTotpKey("hunter2!")).toBeNull(); // not base32
    expect(parseTotpKey("JBSW")).toBeNull(); // base32 but too short for a real secret
    expect(parseTotpKey("otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP")).toBeNull();
    expect(parseTotpKey("otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&digits=7")).toBeNull();
    expect(parseTotpKey("otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&algorithm=MD5")).toBeNull();
    expect(parseTotpKey("")).toBeNull();
  });

  it("isTotpKey is the boolean of the same check", () => {
    expect(isTotpKey("JBSWY3DPEHPK3PXP")).toBe(true);
    expect(isTotpKey("my-password")).toBe(false);
  });
});

describe("generateTotp", () => {
  it("produces a six-digit code from a setup key, and null from junk", () => {
    const code = generateTotp("JBSWY3DPEHPK3PXP", 59_000);
    expect(code).toMatch(/^\d{6}$/);
    expect(generateTotp("not a key", 59_000)).toBeNull();
  });
});

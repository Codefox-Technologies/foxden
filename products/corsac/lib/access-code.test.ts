import { createHash, createHmac } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";

// hashAccessCode keys on APP_SECRET, read through the env schema.
beforeAll(() => {
  Object.assign(process.env, {
    DATABASE_URL: "postgres://u:p@localhost:5432/db",
    APP_SECRET: "corsac-unit-test-secret-0123456789abcdef",
    BASE_URL: "https://sign.example.com",
    ORG_NAME: "Codefox",
    EMAIL_BACKEND: "none",
  });
});

const { parseAccessCode, ACCESS_CODE_RULE, hashAccessCode } = await import("./access-code");

describe("parseAccessCode", () => {
  it("accepts 4 to 32 characters and trims the ends", () => {
    expect(parseAccessCode("abcd")).toEqual({ ok: true, code: "abcd" });
    expect(parseAccessCode("  Blue otter 42  ")).toEqual({ ok: true, code: "Blue otter 42" });
    expect(parseAccessCode("x".repeat(32))).toEqual({ ok: true, code: "x".repeat(32) });
  });

  it("refuses too short, too long, blank and non-string input", () => {
    for (const bad of ["abc", "   abc  ", "x".repeat(33), "", "    ", undefined, null, 1234]) {
      expect(parseAccessCode(bad)).toEqual({ ok: false, error: ACCESS_CODE_RULE });
    }
  });

  it("refuses control characters inside the code", () => {
    expect(parseAccessCode("ab\ncd")).toMatchObject({ ok: false });
    expect(parseAccessCode("ab\u0000cd")).toMatchObject({ ok: false });
  });
});

describe("hashAccessCode", () => {
  it("is a deterministic 64-hex digest that never contains the code", () => {
    const h = hashAccessCode("rcp_1", "hunter22");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).toBe(hashAccessCode("rcp_1", "hunter22"));
    expect(h).not.toContain("hunter22");
  });

  it("is keyed by recipient and by the exact code (case counts)", () => {
    const base = hashAccessCode("rcp_1", "hunter22");
    expect(hashAccessCode("rcp_2", "hunter22")).not.toBe(base);
    expect(hashAccessCode("rcp_1", "Hunter22")).not.toBe(base);
  });

  it("is not a bare sha256 of the code, so a leaked table cannot be looked up in a rainbow table", () => {
    expect(hashAccessCode("rcp_1", "hunter22")).not.toBe(
      createHash("sha256").update("hunter22").digest("hex"),
    );
  });
});

describe("a stored access-code hash is unchanged", () => {
  it("is the HMAC the hand-rolled code wrote, so a code set before the move still opens", async () => {
    const { hashAccessCode } = await import("./access-code");
    const old = createHmac("sha256", "corsac-unit-test-secret-0123456789abcdef").update("access-code\nrcp_1\n123456").digest("hex");
    expect(hashAccessCode("rcp_1", "123456")).toBe(old);
  });
});

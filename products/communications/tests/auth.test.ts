import { afterEach, describe, expect, it, vi } from "vitest";

describe("same-origin protection", () => {
  const original = process.env;

  afterEach(() => {
    process.env = original;
    vi.resetModules();
  });

  it("accepts only a valid Origin exactly matching BASE_URL's origin", async () => {
    process.env = {
      ...original,
      APP_SECRET: "0123456789abcdef0123456789abcdef",
      DATABASE_URL: "postgres://unused/communications_test",
      BASE_URL: "https://communications.example.test/app",
    };
    const { requireSameOrigin } = await import("@/lib/auth/request");

    expect(() => requireSameOrigin(new Request("https://communications.example.test/mutate", {
      headers: { Origin: "https://communications.example.test" },
    }))).not.toThrow();

    for (const origin of [undefined, "null", "https://other.example.test", "https://communications.example.test/path", "not a url"]) {
      const headers = origin === undefined ? undefined : { Origin: origin };
      expect(() => requireSameOrigin(new Request("https://communications.example.test/mutate", { headers })))
        .toThrowError(expect.objectContaining({ code: "request.invalid_origin", status: 403 }));
    }
  });
});

describe("passwords (the suite's kit)", () => {
  it("still verifies a staff hash written by the old local scrypt format, and asks for it to be re-hashed", async () => {
    const { randomBytes, scryptSync } = await import("node:crypto");
    const { hashPassword, passwordNeedsRehash, verifyPassword } = await import("@codefox/shared/auth/password.ts");
    const salt = randomBytes(16);
    const digest = scryptSync("a-long-test-password", salt, 32, { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const legacy = ["scrypt", 16_384, 8, 1, salt.toString("base64url"), digest.toString("base64url")].join("$");

    await expect(verifyPassword(legacy, "a-long-test-password")).resolves.toBe(true);
    await expect(verifyPassword(legacy, "a-different-password")).resolves.toBe(false);
    expect(passwordNeedsRehash(legacy)).toBe(true);
    expect(passwordNeedsRehash(await hashPassword("a-long-test-password"))).toBe(false);
  });
});

describe("staff session cookie", () => {
  const original = process.env;

  afterEach(() => {
    process.env = original;
    vi.resetModules();
  });

  it("keeps its name, wears the suite's attributes and expires with the session", async () => {
    process.env = {
      ...original,
      APP_SECRET: "0123456789abcdef0123456789abcdef",
      DATABASE_URL: "postgres://unused/communications_test",
      BASE_URL: "https://communications.example.test",
    };
    const { clearedStaffSessionCookie, staffSessionCookie } = await import("@/lib/http/auth");
    const expiresAt = new Date("2026-10-04T18:00:00Z");
    expect(staffSessionCookie("ses_token", expiresAt)).toBe(
      "communications_session=ses_token; HttpOnly; Path=/; SameSite=Lax; Expires=Sun, 04 Oct 2026 18:00:00 GMT; Secure",
    );
    expect(clearedStaffSessionCookie()).toMatch(/^communications_session=; HttpOnly; Path=\/; SameSite=Lax; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; Secure$/);
  });
});

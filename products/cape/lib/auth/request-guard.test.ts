import { beforeAll, describe, expect, it } from "vitest";
import { isSameOrigin, postAuthUrl } from "./request-guard";

beforeAll(() => {
  process.env.DATABASE_URL = "postgres://x:y@localhost/z";
  process.env.APP_SECRET = "0123456789abcdef0123456789abcdef";
  process.env.BASE_URL = "https://operator.example";
  process.env.ORG_NAME = "T";
  process.env.EMAIL_BACKEND = "none";
});

const req = (headers: Record<string, string>) =>
  new Request("https://operator.example/api/auth/login", { headers });

describe("isSameOrigin", () => {
  it("accepts a real matching origin", () => {
    expect(isSameOrigin(req({ origin: "https://operator.example" }))).toBe(true);
  });

  it("rejects a real non-matching origin", () => {
    expect(isSameOrigin(req({ origin: "https://attacker.example" }))).toBe(false);
  });

  it("accepts a null origin with same-origin fetch metadata", () => {
    expect(
      isSameOrigin(req({ origin: "null", "sec-fetch-site": "same-origin" })),
    ).toBe(true);
  });

  it("accepts a null origin for a user-initiated navigation", () => {
    expect(isSameOrigin(req({ origin: "null", "sec-fetch-site": "none" }))).toBe(true);
  });

  it("rejects a null origin without same-origin fetch metadata", () => {
    expect(isSameOrigin(req({ origin: "null" }))).toBe(false);
    expect(
      isSameOrigin(req({ origin: "null", "sec-fetch-site": "cross-site" })),
    ).toBe(false);
  });

  it("accepts an absent origin with same-origin fetch metadata", () => {
    expect(isSameOrigin(req({ "sec-fetch-site": "same-origin" }))).toBe(true);
  });
});

describe("postAuthUrl", () => {
  const BASE_URL = "https://operator.example";
  it("returns an already-resolved absolute URL for a safe destination", () => {
    expect(postAuthUrl("/forms/abc")).toBe(`${BASE_URL}/forms/abc`);
  });

  it("rejects a normalized double-slash pathname", () => {
    expect(postAuthUrl("/.//evil.com")).toBe(`${BASE_URL}/console`);
  });

  it("rejects what browsers read as another host: a backslash, a control character, a scheme", () => {
    for (const next of ["/\\evil.com", "/\t/evil.com", "https://evil.com", "//evil.com"]) {
      expect(postAuthUrl(next)).toBe(`${BASE_URL}/console`);
    }
  });
});

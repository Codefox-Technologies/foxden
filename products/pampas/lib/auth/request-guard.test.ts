import { beforeAll, describe, expect, it } from "vitest";
import { isSameOrigin } from "./request-guard";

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

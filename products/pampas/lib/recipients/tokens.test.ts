import { beforeAll, describe, expect, it } from "vitest";
import { deriveRightsToken } from "@/lib/responses/tokens";
import { deriveRecipientToken, deriveRecipientResumeToken, maskEmail, stopToken, verifyStopToken } from "./tokens";

beforeAll(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "recipient-tokens-unit-test-secret-32";
  process.env.BASE_URL = "https://forms.example.test";
  process.env.ORG_NAME = "Pampas Test";
  process.env.EMAIL_BACKEND = "none";
});

describe("deriveRecipientToken", () => {
  it("is deterministic", () => {
    expect(deriveRecipientToken("rcp_one")).toBe(deriveRecipientToken("rcp_one"));
    expect(deriveRecipientToken("rcp_one")).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("differs from deriveRightsToken for the same id (domain-separated messages)", () => {
    expect(deriveRecipientToken("abc")).not.toBe(deriveRightsToken("abc"));
  });

  it("differs from deriveRecipientResumeToken for the same id", () => {
    expect(deriveRecipientToken("abc")).not.toBe(deriveRecipientResumeToken("abc"));
  });
});

describe("stopToken", () => {
  it("round-trips through verifyStopToken", () => {
    expect(verifyStopToken(stopToken("rcp_one"))).toBe("rcp_one");
  });

  it("rejects a tampered signature", () => {
    const token = stopToken("rcp_one");
    const flipped = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
    expect(verifyStopToken(flipped)).toBeNull();
  });

  it("rejects a signature moved onto another recipient id", () => {
    const sig = stopToken("rcp_one").split(".").slice(1).join(".");
    expect(verifyStopToken(`rcp_two.${sig}`)).toBeNull();
  });

  it("rejects a token with no dot", () => {
    expect(verifyStopToken("rcp_one")).toBeNull();
  });
});

describe("maskEmail", () => {
  it("keeps the first local character and the domain", () => {
    expect(maskEmail("anna@client.com")).toBe("a***@client.com");
  });
});

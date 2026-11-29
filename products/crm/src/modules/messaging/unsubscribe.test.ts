import { beforeAll, describe, expect, it } from "vitest";

beforeAll(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
  process.env.APP_ORIGIN = "https://crm.example.com";
});

describe("unsubscribe tokens", () => {
  // The first import of the module, inside this test, loads the env schema: past 5 s on a busy laptop.
  it("round-trips the contact id", async () => {
    const { unsubscribeToken, verifyUnsubscribeToken } = await import("./unsubscribe");
    expect(verifyUnsubscribeToken(unsubscribeToken("ct_abc123"))).toBe("ct_abc123");
  }, 30_000);

  it("rejects a tampered contact id", async () => {
    const { unsubscribeToken, verifyUnsubscribeToken } = await import("./unsubscribe");
    // The whole point: swapping the id must not let you unsubscribe someone
    // else, even though the MAC is a genuine one this app minted.
    const mac = unsubscribeToken("ct_abc123").split(".")[1];
    expect(verifyUnsubscribeToken(`ct_victim.${mac}`)).toBeNull();
  });

  it("rejects malformed and empty tokens", async () => {
    const { verifyUnsubscribeToken } = await import("./unsubscribe");
    for (const bad of ["", ".", "no-dot", ".mac-only", "ct_abc123.", "ct_abc123.short"]) {
      expect(verifyUnsubscribeToken(bad)).toBeNull();
    }
  });

  it("builds a one-click header pair pointing at the app's own origin", async () => {
    const { unsubscribeHeaders } = await import("./unsubscribe");
    const headers = unsubscribeHeaders("ct_abc123");
    expect(headers["List-Unsubscribe"]).toMatch(
      /^<https:\/\/crm\.example\.com\/api\/unsubscribe\?t=ct_abc123\.[\w-]+>$/,
    );
    expect(headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
  });
});

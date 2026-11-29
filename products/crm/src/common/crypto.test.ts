import { beforeAll, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";

beforeAll(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
});

describe("webhook HMAC verification", () => {
  it("accepts a valid signature (with and without sha256= prefix)", async () => {
    const { verifyHmacSignature } = await import("./crypto");
    const secret = "webhook-secret";
    const body = JSON.stringify({ name: "Test", email: "t@t.ae" });
    const sig = createHmac("sha256", secret).update(body).digest("hex");
    expect(verifyHmacSignature(secret, body, sig)).toBe(true);
    expect(verifyHmacSignature(secret, body, `sha256=${sig}`)).toBe(true);
  });
  it("rejects tampered bodies and wrong secrets", async () => {
    const { verifyHmacSignature, hmacSignature } = await import("./crypto");
    const body = '{"a":1}';
    const sig = hmacSignature("secret-1", body);
    expect(verifyHmacSignature("secret-1", '{"a":2}', sig)).toBe(false);
    expect(verifyHmacSignature("secret-2", body, sig)).toBe(false);
    expect(verifyHmacSignature("secret-1", body, null)).toBe(false);
  });
  it("token hashing is purpose-separated", async () => {
    const { hashToken } = await import("./crypto");
    expect(hashToken("tok", "session")).not.toBe(hashToken("tok", "invite"));
    expect(hashToken("tok", "session")).toBe(hashToken("tok", "session"));
  });
});

describe("this service's derivation is a wire format", () => {
  const SECRET = "test-secret-0123456789abcdef0123456789abcdef";

  it("pins the stored hash for a known secret, token and purpose", async () => {
    // Every `token_hash` row and every encrypted Google refresh token in the
    // production CRM was written under `codefox-crm:<purpose>` — no version
    // suffix. This literal is what makes a change to the derivation string a
    // failing test rather than a CRM in which no session or invite resolves
    // and every stored Google token decrypts to a thrown error.
    const { hashToken } = await import("./crypto");
    const key = createHmac("sha256", SECRET).update("codefox-crm:session").digest();
    const expected = createHmac("sha256", key).update("known-token").digest("hex");
    expect(hashToken("known-token", "session")).toBe(expected);
  });

  it("attack: cross-service token reuse — Admin's derivation must not validate here", async () => {
    // Admin derives with `codefox-auth:<purpose>:v<version>`. If the two
    // services ever share an APP_SECRET value (a copy-pasted .env, one vault
    // entry), the distinct prefixes are the ONLY thing stopping an invite
    // token minted by the console from matching an invitation row here.
    const { hashToken } = await import("./crypto");
    const adminKey = createHmac("sha256", SECRET).update("codefox-auth:invite:v1").digest();
    const adminHash = createHmac("sha256", adminKey).update("known-token").digest("hex");
    expect(hashToken("known-token", "invite")).not.toBe(adminHash);
  });
});

describe("timestamped worker HMAC verification", () => {
  it("accepts a current signature and rejects a replay outside five minutes", async () => {
    const { timestampedHmacSignature, verifyTimestampedHmacSignature } = await import("./crypto");
    const secret = "acquisition-secret";
    const body = JSON.stringify({ workerId: "worker-1" });
    const timestamp = "1784635200";
    const signature = timestampedHmacSignature(secret, timestamp, body);
    const now = new Date(Number(timestamp) * 1000);
    expect(verifyTimestampedHmacSignature(secret, timestamp, body, signature, now)).toBe(true);
    expect(
      verifyTimestampedHmacSignature(
        secret,
        timestamp,
        body,
        signature,
        new Date(now.getTime() + 301_000),
      ),
    ).toBe(false);
  });
});

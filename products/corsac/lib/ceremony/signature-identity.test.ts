import { describe, expect, it } from "vitest";
import { CONSENT_TEXT, CONSENT_TEXT_VERSION, RETENTION_DAYS, subjectDigest } from "./signature-identity";

// env() validates the whole schema on first call, so a unit test that only
// wants APP_SECRET still has to satisfy its neighbours — same shape as
// lib/crypto/secretbox.test.ts.
process.env.DATABASE_URL = "postgres://x/y";
process.env.APP_SECRET = "corsac-unit-test-secret-0123456789";
process.env.BASE_URL = "http://localhost:3000";
process.env.ORG_NAME = "T";
process.env.EMAIL_BACKEND = "none";

describe("subjectDigest", () => {
  it("normalises case and surrounding space, so one mailbox is one row", () => {
    const a = subjectDigest("Ada@Example.com");
    expect(subjectDigest("  ada@example.com  ")).toBe(a);
    expect(subjectDigest("ADA@EXAMPLE.COM")).toBe(a);
  });

  it("is a 64-char hex digest, never the address", () => {
    const d = subjectDigest("ada@example.com");
    expect(d).toMatch(/^[0-9a-f]{64}$/);
    expect(d).not.toContain("ada");
    expect(d).not.toContain("example");
  });

  it("separates different mailboxes", () => {
    expect(subjectDigest("a@x.com")).not.toBe(subjectDigest("b@x.com"));
  });

  it("is peppered — the same address under a different instance secret differs", async () => {
    const mine = subjectDigest("ada@example.com");
    // A dump of this table is not a lookup from email to handwriting unless you
    // also hold APP_SECRET; rotating it orphans every row on purpose.
    const { createHmac } = await import("node:crypto");
    const unpeppered = createHmac("sha256", "some-other-secret")
      .update("ada@example.com")
      .digest("hex");
    expect(mine).not.toBe(unpeppered);
  });
});

describe("consent record", () => {
  it("pins a version, so a later rewording cannot claim retroactive consent", () => {
    expect(CONSENT_TEXT_VERSION).toBe(1);
    expect(CONSENT_TEXT).toContain("delete it at any time");
  });

  it("bounds retention", () => {
    expect(RETENTION_DAYS).toBe(365);
  });
});

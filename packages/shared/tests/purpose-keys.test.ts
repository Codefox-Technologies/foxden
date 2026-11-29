import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createPurposeKeys,
  generateToken,
  safeEqual,
  sha256Hex,
} from "../src/crypto/purpose-keys.ts";

/** The literal APP_SECRET both products' unit tests use. */
const SECRET = "0123456789abcdef0123456789abcdef";

/** Admin (`products/admin/apps/auth`): versioned derivation, `codefox-auth`. */
const auth = createPurposeKeys<"session" | "invite" | "signing">({
  secret: () => SECRET,
  servicePrefix: "codefox-auth",
  keyVersion: 1,
});

/** Fennec (`products/crm`): unversioned derivation, `codefox-crm`. */
const crm = createPurposeKeys<"session" | "invite" | "google-token">({
  secret: () => SECRET,
  servicePrefix: "codefox-crm",
});

describe("the derivation input is a wire format", () => {
  // These hexes are the bytes every `token_hash` column and every AES box in
  // BOTH production databases is keyed by. They are pinned as literals, not
  // recomputed from a template, precisely so an edit to the derivation string
  // fails here instead of silently invalidating every session, invite, MCP key
  // and encrypted Google refresh token in production.
  it("pins Admin's versioned key: HMAC(secret, 'codefox-auth:<purpose>:v<version>')", () => {
    expect(auth.purposeKey("invite").toString("hex")).toBe(
      "1caab7f5703d86316cc5fc0ff52f5954878a20e659e4c165a156ba1d818bd09d",
    );
    expect(auth.purposeKey("session").toString("hex")).toBe(
      "331bfd50b91b339df611952b12f90028f3b77633bae2061de79e4f9887f17e7e",
    );
    expect(auth.purposeKey("signing", 2).toString("hex")).toBe(
      "34db90ce5782d4f003eafbf2c4c03a80551779066303b2e98625c45e36c9173f",
    );
  });

  it("pins Fennec's unversioned key: HMAC(secret, 'codefox-crm:<purpose>')", () => {
    expect(crm.purposeKey("invite").toString("hex")).toBe(
      "284783f3f432cd30b493252cd36ff3ddcbb06ca2716dbcfd8cae7ccdd2d84b82",
    );
    expect(crm.purposeKey("session").toString("hex")).toBe(
      "795da7c302b78906c950e4feb2e51fcbed7374f8a15d6df133c7a5361709663c",
    );
  });

  it("an omitted keyVersion is not the same wire format as keyVersion: 1", () => {
    // The tempting "tidy-up" — give every service a version suffix — would
    // re-key every row Fennec has ever stored.
    const versioned = createPurposeKeys<"invite">({
      secret: () => SECRET,
      servicePrefix: "codefox-crm",
      keyVersion: 1,
    });
    expect(versioned.purposeKey("invite").toString("hex")).not.toBe(
      crm.purposeKey("invite").toString("hex"),
    );
  });
});

describe("purpose-keyed token hashing", () => {
  it("a token is deterministic under one purpose", () => {
    expect(auth.hashToken("t", "invite")).toBe(auth.hashToken("t", "invite"));
  });

  it("attack: cross-purpose token confusion — an invite token is not a session token", () => {
    // Both columns store a hex digest of a bearer token. Without independent
    // per-purpose keys, an invitation token (which an admin pastes into a chat
    // message, and which is therefore semi-public) would hash to a value that
    // also matches the sessions table — turning "I was invited" into "I am
    // logged in".
    const token = generateToken();
    expect(auth.hashToken(token, "invite")).not.toBe(auth.hashToken(token, "session"));
    expect(crm.hashToken(token, "invite")).not.toBe(crm.hashToken(token, "session"));
  });

  it("attack: cross-service token reuse — Fennec's derivation must not validate in Admin", () => {
    // If the two services ever share an APP_SECRET value (a copy-pasted .env,
    // one vault entry), the distinct service prefixes are the ONLY thing
    // stopping an invite token minted by the CRM from matching an invitation
    // row in the console — and vice versa.
    const token = generateToken();
    expect(auth.hashToken(token, "invite")).not.toBe(crm.hashToken(token, "invite"));

    // Spelled out against a hand-built Fennec hash, so the property survives a
    // refactor that changes how `crm` above is constructed.
    const fennecKey = createHmac("sha256", SECRET).update("codefox-crm:invite").digest();
    const fennecHash = createHmac("sha256", fennecKey).update(token).digest("hex");
    expect(crm.hashToken(token, "invite")).toBe(fennecHash);
    expect(auth.hashToken(token, "invite")).not.toBe(fennecHash);
  });

  it("attack: unkeyed-digest substitution — the stored hash is keyed, not plain sha256", () => {
    // A plain digest of a token is offline-guessable and, worse, computable by
    // anyone who can read the database and wants to mint a matching row.
    const token = generateToken();
    expect(auth.hashToken(token, "session")).not.toBe(sha256Hex(token));
  });

  it("generates 256 bits of URL-safe randomness, never repeating", () => {
    const tokens = new Set(Array.from({ length: 200 }, () => generateToken()));
    expect(tokens.size).toBe(200);
    for (const t of tokens) expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("safeEqual", () => {
  it("compares equal strings as equal and unequal as unequal", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
  });

  it("attack: length-mismatch crash — a different-length input returns false, never throws", () => {
    // `timingSafeEqual` throws on differing lengths; an unguarded call turns a
    // wrong token into a 500 (and, in a catch-all handler, potentially a pass).
    expect(safeEqual("abc", "abcdef")).toBe(false);
    expect(safeEqual("", "x")).toBe(false);
  });
});

describe("secrets at rest (AES-256-GCM)", () => {
  it("round-trips under the same purpose and key version", () => {
    const wrapped = auth.encryptSecret("ed25519-private-key-material", "signing");
    expect(wrapped).not.toContain("ed25519-private-key-material");
    expect(auth.decryptSecret(wrapped, "signing")).toBe("ed25519-private-key-material");
  });

  it("keeps the base64url(iv | tag | ciphertext) box layout", () => {
    // Not the `v1:...` secretbox format: both production databases are full of
    // boxes in this layout, and the reader is the same function as the writer.
    const buf = Buffer.from(crm.encryptSecret("refresh-token", "google-token"), "base64url");
    expect(buf.length).toBe(12 + 16 + "refresh-token".length);
  });

  it("attack: ciphertext tampering — a flipped byte throws instead of decrypting", () => {
    const buf = Buffer.from(auth.encryptSecret("ed25519-private-key", "signing"), "base64url");
    const target = buf[30];
    if (target === undefined) throw new Error("ciphertext shorter than expected");
    buf[30] = target ^ 0x01;
    expect(() => auth.decryptSecret(buf.toString("base64url"), "signing")).toThrow();
  });

  it("attack: auth-tag stripping — a zeroed GCM tag does not decrypt", () => {
    const buf = Buffer.from(auth.encryptSecret("ed25519-private-key", "signing"), "base64url");
    buf.fill(0, 12, 28);
    expect(() => auth.decryptSecret(buf.toString("base64url"), "signing")).toThrow();
  });

  it("attack: wrapped-key version confusion — the wrong key_version fails loudly", () => {
    // `key_version` records which secret-derived key wrapped a row. If
    // decrypting under the wrong version returned plausible bytes instead of
    // throwing, a half-finished re-wrap would publish a JWKS entry whose
    // private half is garbage.
    const wrapped = auth.encryptSecret("ed25519-private-key-material", "signing", 1);
    expect(() => auth.decryptSecret(wrapped, "signing", 2)).toThrow();
  });

  it("attack: purpose confusion at rest — the session key cannot unwrap a signing key", () => {
    const wrapped = auth.encryptSecret("ed25519-private-key-material", "signing");
    expect(() => auth.decryptSecret(wrapped, "session")).toThrow();
  });

  it("does not reuse an IV across encryptions of identical plaintext", () => {
    // GCM catastrophically loses confidentiality on IV reuse under one key.
    expect(auth.encryptSecret("same", "signing")).not.toBe(auth.encryptSecret("same", "signing"));
  });

  it("attack: cross-service unwrap — Fennec's key cannot open Admin's box", () => {
    const shared = createPurposeKeys<"signing">({
      secret: () => SECRET,
      servicePrefix: "codefox-crm",
      keyVersion: 1,
    });
    const wrapped = auth.encryptSecret("ed25519-private-key-material", "signing");
    expect(() => shared.decryptSecret(wrapped, "signing")).toThrow();
  });
});

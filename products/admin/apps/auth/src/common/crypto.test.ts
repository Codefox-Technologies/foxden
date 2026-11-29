import { createHmac } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { resetEnvCacheForTests } from "@/config/env";
import {
  CURRENT_KEY_VERSION,
  decryptSecret,
  encryptSecret,
  generateToken,
  hashToken,
  sha256Hex,
} from "./crypto";

// The mechanics (the box layout, safeEqual, GCM tamper/tag/IV behaviour) are
// tested once in `packages/shared/tests/purpose-keys.test.ts`. What is tested
// here is THIS service's wiring: its prefix, its key version, and the
// separations its own purpose vocabulary exists to make.

const SECRET = "0123456789abcdef0123456789abcdef";

beforeAll(() => {
  process.env.DATABASE_URL = "postgres://auth:auth@localhost:5432/codefox_auth";
  process.env.APP_SECRET = SECRET;
  process.env.HOME_ORG_ID = "org_codefox";
  resetEnvCacheForTests();
});

describe("this service's derivation is a wire format", () => {
  it("pins the stored hash for a known secret, token and purpose", () => {
    // Every `token_hash` row in the production identity database was written
    // by this exact derivation — `codefox-auth:<purpose>:v1`. This literal is
    // what makes a change to the prefix or the version suffix a failing test
    // rather than a console in which no session, invite or MCP key resolves.
    const key = createHmac("sha256", SECRET).update("codefox-auth:invite:v1").digest();
    const expected = createHmac("sha256", key).update("known-token").digest("hex");
    expect(hashToken("known-token", "invite")).toBe(expected);
    expect(CURRENT_KEY_VERSION).toBe(1);
  });
});

describe("purpose-keyed token hashing", () => {
  it("a token is deterministic under one purpose", () => {
    expect(hashToken("t", "invite")).toBe(hashToken("t", "invite"));
  });

  it("attack: cross-purpose token confusion — an invite token is not a session token", () => {
    // Both columns store a hex digest of a bearer token. Without independent
    // per-purpose keys, an invitation token (which an admin pastes into a
    // chat message, and which is therefore semi-public) would hash to a value
    // that also matches `auth_sessions.token_hash` — turning "I was invited"
    // into "I am logged in".
    const token = generateToken();
    expect(hashToken(token, "invite")).not.toBe(hashToken(token, "session"));
    expect(hashToken(token, "signing")).not.toBe(hashToken(token, "session"));
  });

  it("attack: an invitation redeemed as a login — invite and email_login are separate keys", () => {
    // Both are opaque tokens mailed to an address, and both are looked up by
    // hash on an unauthenticated path. But an invitation only *creates* an
    // identity in an org, while an email sign-in link *authenticates as* an
    // existing one. Sharing a key would make a forwarded invite link — which
    // admins paste into chat by design, delivery being out-of-band — redeemable
    // as a console session for whoever the invitation named.
    const token = generateToken();
    expect(hashToken(token, "email_login")).not.toBe(hashToken(token, "invite"));
    expect(hashToken(token, "email_login")).not.toBe(hashToken(token, "session"));
    expect(hashToken(token, "email_login")).not.toBe(hashToken(token, "code"));
  });

  it("attack: cross-service token reuse — Fennec's derivation must not validate here", () => {
    // Fennec derives with `codefox-crm:<purpose>`; this service derives with
    // `codefox-auth:<purpose>:v<version>`. If the two ever share an APP_SECRET
    // value (a copy-pasted .env, one vault entry), the distinct prefixes are
    // the ONLY thing stopping an invite token minted by the CRM from matching
    // an invitation row here — and vice versa.
    const token = generateToken();
    const fennecKey = createHmac("sha256", SECRET).update("codefox-crm:invite").digest();
    const fennecHash = createHmac("sha256", fennecKey).update(token).digest("hex");
    expect(hashToken(token, "invite")).not.toBe(fennecHash);
  });

  it("attack: unkeyed-digest substitution — the stored hash is keyed, not plain sha256", () => {
    // A plain digest of a token is offline-guessable and, worse, computable by
    // anyone who can read the database and wants to mint a matching row.
    const token = generateToken();
    expect(hashToken(token, "session")).not.toBe(sha256Hex(token));
  });
});

describe("secrets at rest (AES-256-GCM)", () => {
  it("round-trips under the same purpose and key version", () => {
    const secret = "ed25519-private-key-material";
    const wrapped = encryptSecret(secret, "signing");
    expect(wrapped).not.toContain(secret);
    expect(decryptSecret(wrapped, "signing")).toBe(secret);
  });

  it("attack: wrapped-key version confusion — the wrong key_version fails loudly", () => {
    // `key_version` records which APP_SECRET-derived key wrapped a row. If
    // decrypting under the wrong version returned plausible bytes instead of
    // throwing, a half-finished re-wrap would publish a JWKS entry whose
    // private half is garbage — and every assertion it signed would fail
    // verification at the consumer, not here.
    const wrapped = encryptSecret("ed25519-private-key-material", "signing", CURRENT_KEY_VERSION);
    expect(() => decryptSecret(wrapped, "signing", CURRENT_KEY_VERSION + 1)).toThrow();
  });

  it("attack: purpose confusion at rest — the session key cannot unwrap a signing key", () => {
    const wrapped = encryptSecret("ed25519-private-key-material", "signing");
    expect(() => decryptSecret(wrapped, "session")).toThrow();
  });
});

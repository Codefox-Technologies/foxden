import { describe, expect, it, vi } from "vitest";
import { sha256Hex } from "@/common/crypto";
import { CHALLENGE_TTL_MS, MAX_VERIFY_ATTEMPTS, releaseSecretMatches, whyNotVerifiable } from "./service";

/**
 * The pure half of the service. What the database decides — the atomic
 * attempt spend, supersession under the one-live-name-per-IPv4 index, the
 * weekly cap's count, labels never reused — is pinned against real Postgres
 * in `tests/integration/hosted-names.test.ts`.
 */

vi.mock("@/db/client", () => ({ db: {} }));

const NOW = new Date("2026-10-02T17:10:00.000Z");
const pending = { status: "pending", expiresAt: new Date(NOW.getTime() + CHALLENGE_TTL_MS), verifyAttempts: 0 };

describe("whyNotVerifiable", () => {
  it("lets a pending, unexpired row with attempts left through", () => {
    expect(whyNotVerifiable(pending, NOW)).toBeNull();
    expect(whyNotVerifiable({ ...pending, verifyAttempts: MAX_VERIFY_ATTEMPTS - 1 }, NOW)).toBeNull();
  });

  it("answers in the contract's precedence: not_found, not_pending, expired, rate_limited", () => {
    expect(whyNotVerifiable(undefined, NOW)).toBe("not_found");
    expect(whyNotVerifiable({ ...pending, status: "live", expiresAt: new Date(0), verifyAttempts: 5 }, NOW)).toBe("not_pending");
    expect(whyNotVerifiable({ ...pending, status: "released" }, NOW)).toBe("not_pending");
    expect(whyNotVerifiable({ ...pending, expiresAt: new Date(0), verifyAttempts: 5 }, NOW)).toBe("expired");
    expect(whyNotVerifiable({ ...pending, verifyAttempts: 5 }, NOW)).toBe("rate_limited");
  });

  it("expires at the deadline itself, not a moment after (attack: verifying a stale challenge)", () => {
    expect(whyNotVerifiable({ ...pending, expiresAt: NOW }, NOW)).toBe("expired");
  });

  it("caps attempts at five (attack: using the verifier as a request cannon against one address)", () => {
    expect(MAX_VERIFY_ATTEMPTS).toBe(5);
    expect(whyNotVerifiable({ ...pending, verifyAttempts: 5 }, NOW)).toBe("rate_limited");
    expect(whyNotVerifiable({ ...pending, verifyAttempts: 6 }, NOW)).toBe("rate_limited");
  });
});

describe("releaseSecretMatches (attack: probing which labels exist through DELETE)", () => {
  const secret = "s".repeat(43);
  const stored = sha256Hex(secret);

  it("matches only the secret behind the stored hash", () => {
    expect(releaseSecretMatches(stored, secret)).toBe(true);
    expect(releaseSecretMatches(stored, `${secret}x`)).toBe(false);
    expect(releaseSecretMatches(stored, "")).toBe(false);
    expect(releaseSecretMatches(stored, null)).toBe(false);
  });

  it("gives an unknown label, a never-verified name and a wrong secret the same answer", () => {
    const unknownLabel = releaseSecretMatches(undefined, secret);
    const neverVerified = releaseSecretMatches(null, secret);
    const wrongSecret = releaseSecretMatches(stored, "wrong");
    expect([unknownLabel, neverVerified, wrongSecret]).toEqual([false, false, false]);
  });

  it("cannot be satisfied by presenting the stored hash itself (attack: replaying a database read)", () => {
    expect(releaseSecretMatches(stored, stored)).toBe(false);
  });

  it("is not fooled by an empty secret against an empty hash", () => {
    expect(releaseSecretMatches("", "")).toBe(false);
    expect(releaseSecretMatches(sha256Hex(""), "")).toBe(false);
  });
});

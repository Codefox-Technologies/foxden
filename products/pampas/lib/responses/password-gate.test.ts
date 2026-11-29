import { beforeAll, describe, expect, it } from "vitest";
import { mintPasswordProof, verifyPasswordProof, PASSWORD_PROOF_TTL_MS } from "./password-gate";

beforeAll(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "password-gate-unit-test-secret-32ch";
  process.env.BASE_URL = "https://forms.example.test";
  process.env.ORG_NAME = "Pampas Test";
  process.env.EMAIL_BACKEND = "none";
});

const HASH_A = "$argon2id$fake-hash-a";
const HASH_B = "$argon2id$fake-hash-b";

describe("password proofs", () => {
  it("round-trips for the form and hash it was minted for, in the <expiresMs>.<sig> shape", () => {
    const now = 1_700_000_000_000;
    const proof = mintPasswordProof("frm_one", HASH_A, now);

    expect(proof).toMatch(/^\d+\.[A-Za-z0-9_-]+$/);
    expect(Number(proof.split(".")[0])).toBe(now + PASSWORD_PROOF_TTL_MS);
    expect(verifyPasswordProof(proof, "frm_one", HASH_A, now)).toBe(true);
  });

  it("expires after the 24h TTL", () => {
    const now = 1_700_000_000_000;
    const proof = mintPasswordProof("frm_one", HASH_A, now);

    expect(verifyPasswordProof(proof, "frm_one", HASH_A, now + PASSWORD_PROOF_TTL_MS - 1)).toBe(true);
    expect(verifyPasswordProof(proof, "frm_one", HASH_A, now + PASSWORD_PROOF_TTL_MS)).toBe(false);
  });

  it("rejects the same proof for another form", () => {
    const proof = mintPasswordProof("frm_one", HASH_A);

    expect(verifyPasswordProof(proof, "frm_two", HASH_A)).toBe(false);
  });

  it("is revoked by a password change — a proof minted under the old hash fails the new one", () => {
    const proof = mintPasswordProof("frm_one", HASH_A);

    expect(verifyPasswordProof(proof, "frm_one", HASH_B)).toBe(false);
  });

  it("always fails for a null hash (unprotected form), a missing proof, or a malformed proof", () => {
    const proof = mintPasswordProof("frm_one", HASH_A);

    expect(verifyPasswordProof(proof, "frm_one", null)).toBe(false);
    expect(verifyPasswordProof(undefined, "frm_one", HASH_A)).toBe(false);
    expect(verifyPasswordProof("", "frm_one", HASH_A)).toBe(false);
    expect(verifyPasswordProof("not-a-proof", "frm_one", HASH_A)).toBe(false);
    expect(verifyPasswordProof(`${Date.now() + 60_000}.`, "frm_one", HASH_A)).toBe(false);
  });
});

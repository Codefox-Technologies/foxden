import { describe, expect, it } from "vitest";
import { newToken, sha256Hex, TOKEN_ALPHABET } from "../src/auth/tokens.ts";

describe("auth tokens", () => {
  it("mints 32 chars over the id alphabet, never the same twice", () => {
    const a = newToken();
    const b = newToken();
    expect(a).toHaveLength(32);
    expect(a).toMatch(new RegExp(`^[${TOKEN_ALPHABET}]{32}$`));
    expect(a).not.toBe(b);
  });
  it("stores as a stable sha256 hex digest", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

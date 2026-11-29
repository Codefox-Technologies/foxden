import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSecretbox, legacyDotted, legacyPacked } from "../src/crypto/secretbox.ts";

const box = createSecretbox({ secret: () => "secretbox-unit-test-secret-32-chars!", salt: "test-secretbox" });

describe("secretbox", () => {
  it("round-trips", () => {
    expect(box.decryptSecret(box.encryptSecret("whsec_abc"))).toBe("whsec_abc");
  });
  it("rejects tampered ciphertext", () => {
    const parts = box.encryptSecret("whsec_abc").split(":");
    parts[3] = (parts[3]![0] === "A" ? "B" : "A") + parts[3]!.slice(1); // flip one ct char
    expect(() => box.decryptSecret(parts.join(":"))).toThrow();
  });
  it("rejects a malformed box", () => {
    expect(() => box.decryptSecret("nonsense")).toThrow();
    expect(() => box.decryptSecret("v2:a:b:c")).toThrow();
  });
  it("boxes are versioned and never leak the plaintext", () => {
    const sealed = box.encryptSecret("whsec_abc");
    expect(sealed.startsWith("v1:")).toBe(true);
    expect(sealed).not.toContain("whsec_abc");
  });
  it("domain-separates by salt: another product's box cannot open it", () => {
    const other = createSecretbox({ secret: () => "secretbox-unit-test-secret-32-chars!", salt: "other" });
    expect(() => other.decryptSecret(box.encryptSecret("x"))).toThrow();
  });
});

describe("secretbox legacy readers (read-old, write-new)", () => {
  const key = randomBytes(32);
  const gcm = (plain: string, aad?: string) => {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", key, iv);
    if (aad) c.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return { iv, tag: c.getAuthTag(), ct };
  };
  const mk = (legacy = [legacyPacked("base64"), legacyPacked("base64url"), legacyDotted]) => createSecretbox({ key: () => key, legacy });

  it("opens a packed base64 row written before v1, and writes v1 from then on", () => {
    const { iv, tag, ct } = gcm("calendar-token");
    const old = Buffer.concat([iv, tag, ct]).toString("base64");
    const b = mk();
    expect(b.decryptSecret(old)).toBe("calendar-token");
    expect(b.encryptSecret("calendar-token").startsWith("v1:")).toBe(true);
  });

  it("opens a packed base64url row bound to its AAD", () => {
    const { iv, tag, ct } = gcm("a line", "m_1\0s_1");
    const old = Buffer.concat([iv, tag, ct]).toString("base64url");
    expect(mk().decryptSecret(old, Buffer.from("m_1\0s_1"))).toBe("a line");
    expect(() => mk().decryptSecret(old, Buffer.from("m_2\0s_1"))).toThrow();
    expect(() => mk().decryptSecret(old)).toThrow();
  });

  it("opens a dotted nonce.tag.body row", () => {
    const { iv, tag, ct } = gcm("{\"a\":1}", "inst_1");
    const old = [iv, tag, ct].map((v) => v.toString("base64")).join(".");
    expect(mk().decryptSecret(old, "inst_1")).toBe("{\"a\":1}");
    expect(() => mk().decryptSecret(old, "inst_2")).toThrow();
  });

  it("attack: a legacy row is not readable by a box with no legacy reader, and a tampered legacy row fails", () => {
    const { iv, tag, ct } = gcm("secret");
    const old = Buffer.concat([iv, tag, ct]).toString("base64");
    expect(() => mk([]).decryptSecret(old)).toThrow("malformed secretbox");
    const flipped = Buffer.from(old, "base64");
    flipped[flipped.length - 1]! ^= 1;
    expect(() => mk().decryptSecret(flipped.toString("base64"))).toThrow();
  });

  it("a box under another key never opens, v1 or legacy", () => {
    const other = createSecretbox({ key: () => randomBytes(32), legacy: [legacyPacked("base64")] });
    expect(() => other.decryptSecret(mk().encryptSecret("x"))).toThrow();
  });
});

import { describe, expect, it } from "vitest";
import { createCapabilityTokens } from "../src/crypto/capability-token.ts";

const secret = "capability-token-test-secret-32ch";
const tokens = (namespace: string) => createCapabilityTokens({ secret, namespace });

const NOW = 1_700_000_000_000;
const EXP = 1_700_003_600_000;

/**
 * THE WIRE FORMAT. Every one of these strings is signed into URLs that are
 * already in people's inboxes; the hex below was computed from the seven
 * hand-written implementations this module replaced. A diff here is a diff in
 * production links, not a test to update.
 */
describe("the signed message and signature at every prefix in use", () => {
  const cases: Array<{
    namespace: string;
    parts: Array<string | number>;
    expiresMs?: number;
    message: string;
    base64url: string;
    hex: string;
  }> = [
    {
      namespace: "file",
      parts: ["fil_abc"],
      expiresMs: EXP,
      message: "file:fil_abc:1700003600000",
      base64url: "8tp20bhV2F0wAAkRQjHgDyYQTNSMHz8UAqDVWqv_qsw",
      hex: "f2da76d1b855d85d300009114231e00f26104cd48c1f3f1402a0d55aabffaacc",
    },
    {
      namespace: "export",
      parts: ["exp_abc"],
      expiresMs: EXP,
      message: "export:exp_abc:1700003600000",
      base64url: "MNfNGxt_HANTQdGx9YY6pc4bUXwE7tv9c5y8_nDNFvo",
      hex: "30d7cd1b1b7f1c035341d1b1f5863aa5ce1b517c04eedbfd739cbcfe70cd16fa",
    },
    {
      namespace: "preview",
      parts: ["frm_1", "ver_1"],
      message: "preview:frm_1:ver_1",
      base64url: "U3ECvQcULlfcnDboMT6HaMWBASsP148g4tPAQcxp1yM",
      hex: "537102bd07142e57dc9c36e8313e8768c581012b0fd78f20e2d3c041cc69d723",
    },
    {
      // pwgate carries its expiry mid-message, ahead of the password hash it
      // binds to — so it is a part, not the builder's trailing `expiresMs`.
      namespace: "pwgate",
      parts: ["frm_1", EXP, "hash_1"],
      message: "pwgate:frm_1:1700003600000:hash_1",
      base64url: "ED9m8lkLHuwczYEoARiOhFKhkwUy0KdL8SRaKWq3vlM",
      hex: "103f66f2590b1eec1ccd812801188e8452a1930532d0a74bf1245a296ab7be53",
    },
    {
      namespace: "recipient",
      parts: ["rcp_1"],
      message: "recipient:rcp_1",
      base64url: "QRGkfTS3UcC-juGrm7PmWZ83_6TIQWi9GlEfVFjJsIs",
      hex: "4111a47d34b751c0be8ee1ab9bb3e6599f37ffa4c84168bd1a511f5458c9b08b",
    },
    {
      namespace: "resume",
      parts: ["rsp_1"],
      message: "resume:rsp_1",
      base64url: "qj2D-NkGVJNhC5tSwHwl8djVgbnve-LD8azdcoEUgSE",
      hex: "aa3d83f8d9065493610b9b52c07c25f1d8d581b9ef7be2c3f1acdd7281148121",
    },
    {
      namespace: "stop",
      parts: ["rcp_1"],
      message: "stop:rcp_1",
      base64url: "cMaIj_TWlF194PXdFYYT5i271e58-Tkqrb9JKRW3OGw",
      hex: "70c6888ff4d6945d7de0f5dd158613e62dbbd5ee7cf9392aadbf492915b7386c",
    },
    {
      namespace: "rights",
      parts: ["rsp_1", 0],
      message: "rights:rsp_1:0",
      base64url: "kkL-9YxpP-vcg3zJOXC27iKRZjpE7H_bKvP402hOQfw",
      hex: "9242fef58c693febdc837cc93970b6ee2291663a44ec7fdb2af3f8d3684e41fc",
    },
    {
      namespace: "honeypot",
      parts: ["frm_1"],
      message: "honeypot:frm_1",
      base64url: "SWrfm-mX9Y5dUoRzNdE5TdJDEkKVOcM_nMi72lgHl0k",
      hex: "496adf9be997f58e5d52847335d1394dd24312429539c33f9cc8bbda58079749",
    },
  ];

  for (const c of cases) {
    it(`${c.namespace}: signs exactly "${c.message}"`, () => {
      const t = tokens(c.namespace);
      expect(t.message(c.parts, c.expiresMs)).toBe(c.message);
      expect(t.mint(c.parts, { expiresMs: c.expiresMs })).toBe(c.base64url);
      expect(t.mint(c.parts, { expiresMs: c.expiresMs, digest: "hex" })).toBe(c.hex);
      expect(t.verify(c.parts, c.base64url, { expiresMs: c.expiresMs })).toBe(true);
    });
  }
});

describe("the `?exp=&sig=` shape", () => {
  const t = tokens("file");
  const sig = t.mint(["fil_abc"], { expiresMs: EXP });

  it("verifies while unexpired", () => {
    expect(t.verifyExpiring(["fil_abc"], String(EXP), sig, NOW)).toBe(true);
  });

  it("rejects once the expiry has passed", () => {
    expect(t.verifyExpiring(["fil_abc"], String(EXP), sig, EXP + 1)).toBe(false);
  });

  it("rejects a missing, non-numeric or unsafe expiry without trusting it", () => {
    for (const exp of [null, undefined, "", "soon", "1e400", "1700003600000.5"]) {
      expect(t.verifyExpiring(["fil_abc"], exp, sig, NOW)).toBe(false);
    }
  });

  it("rejects an expiry edited in the URL — the expiry is signed", () => {
    expect(t.verifyExpiring(["fil_abc"], String(EXP + 60_000), sig, NOW)).toBe(false);
  });
});

/**
 * ATTACK: cross-purpose token substitution. Every one of these tokens is signed
 * under the SAME `APP_SECRET`; the namespace prefix is the only thing between
 * "here is a link to preview your own draft form" and "here is a rights link to
 * somebody's submitted response". A holder of one must not be able to present it
 * as another, for the same id.
 */
describe("attack: cross-purpose token substitution", () => {
  it("a preview: token does not verify as a rights: token for the same id", () => {
    const preview = tokens("preview").mint(["rsp_1", 0]);
    expect(tokens("rights").verify(["rsp_1", 0], preview)).toBe(false);
  });

  it("a recipient: token does not verify as a resume:, stop: or rights: token", () => {
    const invite = tokens("recipient").mint(["id_1"]);
    expect(tokens("resume").verify(["id_1"], invite)).toBe(false);
    expect(tokens("stop").verify(["id_1"], invite)).toBe(false);
    expect(tokens("rights").verify(["id_1"], invite)).toBe(false);
    expect(tokens("recipient").verify(["id_1"], invite)).toBe(true);
  });

  it("a file: signature does not verify an export: of the same id and expiry", () => {
    const fileSig = tokens("file").mint(["abc"], { expiresMs: EXP });
    expect(tokens("export").verifyExpiring(["abc"], String(EXP), fileSig, NOW)).toBe(false);
  });

  it("parts are separated, so one id's token is not another's", () => {
    const t = tokens("preview");
    const sig = t.mint(["frm_1", "ver_1"]);
    expect(t.verify(["frm_1", "ver_2"], sig)).toBe(false);
    expect(t.verify(["frm_2", "ver_1"], sig)).toBe(false);
  });

  it("a token minted under another secret never verifies", () => {
    const other = createCapabilityTokens({ secret: "another-app-secret-32-characters!", namespace: "file" });
    expect(tokens("file").verify(["fil_abc"], other.mint(["fil_abc"]))).toBe(false);
  });
});

/**
 * ATTACK: the missing length check before `timingSafeEqual`. The candidate is
 * attacker-controlled: `timingSafeEqual` THROWS on a length mismatch, so a
 * verifier without the check turns a truncated token into a 500 — and a verifier
 * that "fixes" that by comparing with `===` leaks the signature one byte at a
 * time. Both live in this module now, so both are tested here once.
 */
describe("attack: missing length check before timingSafeEqual", () => {
  const t = tokens("file");
  const sig = t.mint(["fil_abc"], { expiresMs: EXP });

  it("returns false, never throws, for a truncated or padded signature", () => {
    for (const bad of [sig.slice(0, 10), sig.slice(0, -1), sig + "A", "x", ""]) {
      expect(() => t.verify(["fil_abc"], bad, { expiresMs: EXP })).not.toThrow();
      expect(t.verify(["fil_abc"], bad, { expiresMs: EXP })).toBe(false);
    }
  });

  it("returns false for a missing signature", () => {
    expect(t.verify(["fil_abc"], null, { expiresMs: EXP })).toBe(false);
    expect(t.verify(["fil_abc"], undefined, { expiresMs: EXP })).toBe(false);
    expect(t.verifyExpiring(["fil_abc"], String(EXP), null, NOW)).toBe(false);
  });

  it("rejects a same-length signature differing in one byte", () => {
    const flipped = sig.slice(0, -1) + (sig.at(-1) === "A" ? "B" : "A");
    expect(flipped).toHaveLength(sig.length);
    expect(t.verify(["fil_abc"], flipped, { expiresMs: EXP })).toBe(false);
  });
});

describe("the secret is a dependency, never an environment read", () => {
  it("accepts a thunk so a product can resolve its validated env lazily", () => {
    let calls = 0;
    const t = createCapabilityTokens({
      secret: () => {
        calls += 1;
        return secret;
      },
      namespace: "file",
    });
    expect(t.mint(["fil_abc"], { expiresMs: EXP })).toBe("8tp20bhV2F0wAAkRQjHgDyYQTNSMHz8UAqDVWqv_qsw");
    expect(calls).toBe(1); // read at use, not at module load
  });
});

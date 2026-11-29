import { describe, expect, it } from "vitest";
import {
  checkIpv4,
  checkName,
  generateLabel,
  isLabelShaped,
  isPublicIpv4,
  isValidLabel,
  randomSuffix,
  RESERVED_WORDS,
  reservedWordIn,
} from "./policy";

/**
 * The input gates on an unauthenticated route that hands out names under
 * codefox.ai and makes this service fetch a caller-chosen address. Each is the
 * difference between "a starting address for a rented server" and either a
 * phishing host with our name on it or a request to our own loopback.
 */

describe("the server-name rule", () => {
  it("accepts what `foxden cloud` names servers", () => {
    for (const name of ["foxden-fennec", "box1", "abc", "a1-b2-c3", `a${"b".repeat(26)}c`]) {
      expect(checkName(name), name).toEqual({ ok: true, name });
    }
  });

  it("refuses anything that is not a plain DNS label (attack: record-name and URL injection)", () => {
    for (const name of [
      "",
      "ab",
      "1box",
      "-box",
      "box-",
      "Box",
      "box.evil",
      "box/../x",
      "box\n",
      " box",
      "box--twin",
      `a${"b".repeat(27)}c`,
      "*",
      "@",
      "_acme-challenge",
      "xn--bcher-kva",
    ]) {
      expect(checkName(name), JSON.stringify(name)).toEqual({ ok: false, reason: "malformed" });
    }
    for (const value of [null, undefined, 7, ["box"], { name: "box" }]) {
      expect(checkName(value)).toEqual({ ok: false, reason: "malformed" });
    }
  });

  it("refuses a reserved word anywhere in the name (attack: phishing labels under codefox.ai)", () => {
    for (const name of ["paypal-box", "my-bank", "login", "codefox-demo", "secure-wallet", "appleid", "admin-box"]) {
      expect(checkName(name), name).toEqual({ ok: false, reason: "reserved" });
    }
  });

  it("sees through hyphens (attack: `pay-pal`, `log-in`, `sign-in`)", () => {
    for (const name of ["pay-pal", "log-in", "sign-in-now", "micro-soft", "pass-word"]) {
      expect(checkName(name), name).toEqual({ ok: false, reason: "reserved" });
    }
  });

  it("carries the brief's words, all lowercase so a lowercase name can match them", () => {
    for (const word of ["login", "signin", "account", "verify", "secure", "wallet", "bank", "paypal", "apple", "google", "microsoft", "codefox", "admin", "support", "billing", "password"]) {
      expect(RESERVED_WORDS).toContain(word);
    }
    for (const word of RESERVED_WORDS) expect(word).toMatch(/^[a-z0-9]+$/);
    expect(reservedWordIn("foxden-fennec")).toBeNull();
  });
});

describe("labels", () => {
  it("are the name, a hyphen and four lowercase letters", () => {
    for (let i = 0; i < 200; i++) {
      const label = generateLabel("foxden-fennec");
      expect(label).toMatch(/^foxden-fennec-[a-z]{4}$/);
      expect(isValidLabel(label)).toBe(true);
    }
  });

  it("draw the suffix from the CSPRNG without modulo bias", () => {
    // 234 is the largest multiple of 26 below 256; a byte at or above it would
    // favour a–v. Feed only such bytes first and they must all be discarded.
    let calls = 0;
    const random = (size: number) => {
      calls += 1;
      return new Uint8Array(size).fill(calls === 1 ? 250 : 0);
    };
    expect(randomSuffix(random)).toBe("aaaa");
    expect(calls).toBe(2);
  });

  it("never finish a reserved word with the suffix (attack: `pay` + `palx`, or a suffix that is `bank`)", () => {
    // Bytes spelling "bank" first: b=1 a=0 n=13 k=10, then "abcd".
    const sequences = [
      [1, 0, 13, 10, 0, 0, 0, 0],
      [0, 1, 2, 3, 0, 0, 0, 0],
    ];
    let i = 0;
    const random = () => new Uint8Array(sequences[Math.min(i++, sequences.length - 1)]!);
    expect(generateLabel("river", random)).toBe("river-abcd");

    const pal = [
      [15, 0, 11, 23, 0, 0, 0, 0], // "palx" — completes "paypal" behind "pay"
      [25, 25, 25, 25, 0, 0, 0, 0],
    ];
    let j = 0;
    expect(generateLabel("pay", () => new Uint8Array(pal[Math.min(j++, 1)]!))).toBe("pay-zzzz");
  });

  it("are only ever touched by their shape, so a word reserved later never strands an issued name", () => {
    expect(isLabelShaped("foxden-fennec-k7qa")).toBe(false); // digits are not in the suffix alphabet
    expect(isLabelShaped("foxden-fennec-kqaz")).toBe(true);
    expect(isLabelShaped("bank-kqaz")).toBe(true);
    expect(isValidLabel("bank-kqaz")).toBe(false);
    for (const bad of ["kqaz", "a-kqaz", "box--x-kqaz", "box-KQAZ", "box-kqa", "box-kqazz", "*.box-kqaz", "box-kqaz.hosted"]) {
      expect(isLabelShaped(bad), bad).toBe(false);
    }
  });
});

describe("the public-unicast IPv4 rule (also the SSRF guard)", () => {
  it("accepts canonical public addresses", () => {
    for (const ip of ["5.75.1.2", "8.8.8.8", "1.1.1.1", "100.63.255.255", "100.128.0.1", "172.15.255.255", "172.32.0.1", "198.17.255.255", "198.20.0.1", "223.255.255.254", "192.0.1.1", "192.88.98.1", "192.169.0.1"]) {
      expect(checkIpv4(ip), ip).toEqual({ ok: true, ipv4: ip });
    }
  });

  it("refuses every non-public range the brief lists, at both edges", () => {
    for (const ip of [
      "0.0.0.0", "0.255.255.255",
      "10.0.0.0", "10.255.255.255",
      "100.64.0.0", "100.127.255.255",
      "127.0.0.1", "127.255.255.255",
      "169.254.0.0", "169.254.169.254",
      "172.16.0.0", "172.31.255.255",
      "192.0.0.0", "192.0.0.255",
      "192.0.2.0", "192.0.2.255",
      "192.88.99.0", "192.88.99.255",
      "192.168.0.0", "192.168.255.255",
      "198.18.0.0", "198.19.255.255",
      "198.51.100.0", "198.51.100.7",
      "203.0.113.0", "203.0.113.255",
      "224.0.0.1", "239.255.255.255",
      "240.0.0.0", "255.255.255.255",
    ]) {
      expect(checkIpv4(ip), ip).toEqual({ ok: false, reason: "not_public" });
      expect(isPublicIpv4(ip)).toBe(false);
    }
  });

  it("refuses the cloud metadata service (attack: SSRF to 169.254.169.254)", () => {
    expect(checkIpv4("169.254.169.254")).toEqual({ ok: false, reason: "not_public" });
  });

  it("refuses every other spelling of an address instead of normalizing it (attack: octal, hex, short and integer forms)", () => {
    for (const spelling of [
      "0177.0.0.1", // octal 127.0.0.1
      "0x7f.0.0.1", // hex
      "0x7f000001",
      "127.1", // short form
      "127.0.1",
      "2130706433", // integer
      "017700000001",
      "08.8.8.8", // leading zero
      "8.8.8.08",
      "8.8.8.8.",
      ".8.8.8.8",
      "8.8.8",
      "8.8.8.8.8",
      "256.1.1.1",
      "8.8.8.256",
      " 8.8.8.8",
      "8.8.8.8 ",
      "8.8.8.8\n",
      "8.8.8.8/32",
      "8.8.8.8:80",
      "[::ffff:8.8.8.8]",
      "::ffff:127.0.0.1",
      "::1",
      "localhost",
      "८.८.८.८", // non-ASCII digits
      "",
    ]) {
      expect(checkIpv4(spelling), JSON.stringify(spelling)).toEqual({ ok: false, reason: "malformed" });
    }
    for (const value of [null, undefined, 134744072, ["8.8.8.8"]]) {
      expect(checkIpv4(value)).toEqual({ ok: false, reason: "malformed" });
    }
  });
});

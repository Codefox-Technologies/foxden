import { randomBytes } from "node:crypto";

/**
 * Pure, no I/O. These rules keep a name under our own zone from serving a phishing page: the server-name rule,
 * the reserved words, and the public-unicast check, which is also the SSRF guard (the service fetches
 * `http://<ipv4>/…` and the address came from the caller).
 */

export const NAME_PATTERN = /^[a-z][a-z0-9-]{1,26}[a-z0-9]$/;

/** The suffix makes a label unguessable in advance and never reissued. */
const SUFFIX_LENGTH = 4;
const LABEL_PATTERN = /^[a-z][a-z0-9-]{1,26}[a-z0-9]-[a-z]{4}$/;

/**
 * Refused anywhere inside a label, also with its hyphens removed (`pay-pal`, `log-in`). Matching inside words
 * refuses a few innocent names (`riverbank`) on purpose: a server name is free to change, a phishing label is
 * not free to undo.
 */
export const RESERVED_WORDS = [
  "login",
  "logon",
  "signin",
  "signon",
  "account",
  "verify",
  "secure",
  "wallet",
  "bank",
  "paypal",
  "apple",
  "google",
  "microsoft",
  "codefox",
  "admin",
  "support",
  "billing",
  "password",
  "amazon",
  "facebook",
  "github",
  "stripe",
  "coinbase",
  "binance",
  "icloud",
  "outlook",
] as const;

/** The first reserved word inside `text` (or inside it with hyphens removed), or null. */
export function reservedWordIn(text: string): string | null {
  const squashed = text.replace(/-/g, "");
  return RESERVED_WORDS.find((word) => text.includes(word) || squashed.includes(word)) ?? null;
}

type NameCheck = { ok: true; name: string } | { ok: false; reason: "malformed" | "reserved" };

/** Strict: no trimming, no lowercasing. */
export function checkName(input: unknown): NameCheck {
  if (typeof input !== "string" || !NAME_PATTERN.test(input) || input.includes("--")) {
    return { ok: false, reason: "malformed" };
  }
  if (reservedWordIn(input)) return { ok: false, reason: "reserved" };
  return { ok: true, name: input };
}

/**
 * Deliberately without the reserved list, so a word added to it later never strands a name already issued (its
 * records could not be removed).
 */
export function isLabelShaped(label: unknown): label is string {
  return typeof label === "string" && LABEL_PATTERN.test(label) && !label.includes("--");
}

export function isValidLabel(label: unknown): label is string {
  return isLabelShaped(label) && reservedWordIn(label) === null;
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
/** Bytes at or above the largest multiple of 26 below 256 are discarded, so every letter is equally likely. */
const UNBIASED_LIMIT = 256 - (256 % LETTERS.length);

export function randomSuffix(random: (size: number) => Uint8Array = randomBytes): string {
  let out = "";
  while (out.length < SUFFIX_LENGTH) {
    for (const byte of random(SUFFIX_LENGTH * 2)) {
      if (byte < UNBIASED_LIMIT && out.length < SUFFIX_LENGTH) out += LETTERS[byte % LETTERS.length];
    }
  }
  return out;
}

/**
 * The suffix is checked together with the name, because four random letters can finish a reserved word (`pay`
 * + `palx`). A taken label is not checked here: the unique index decides, and the caller retries.
 */
export function generateLabel(name: string, random?: (size: number) => Uint8Array): string {
  for (let attempt = 0; attempt < 32; attempt++) {
    const label = `${name}-${randomSuffix(random)}`;
    if (isValidLabel(label)) return label;
  }
  throw new Error("could not generate a label free of reserved words");
}

export function fqdnFor(label: string, domain: string): string {
  return `${label}.${domain}`;
}

/**
 * Canonical dotted quad only. Everything else is refused, never normalized: `0x7f.1`, `0177.0.0.1`, `127.1`
 * and `2130706433` all mean 127.0.0.1 to some parser, and a check and a fetch that disagree is how an SSRF
 * guard is walked around.
 */
const OCTET = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])";
const CANONICAL_IPV4 = new RegExp(`^${OCTET}(?:\\.${OCTET}){3}$`);

/** Not public unicast (RFC 6890): refused as a record's target and as a target of our own verification fetch. */
const NOT_PUBLIC: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, and every cloud's metadata service
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, and 255.255.255.255
];

function toInt(ipv4: string): number {
  return ipv4.split(".").reduce((acc, octet) => ((acc << 8) | Number(octet)) >>> 0, 0);
}

const NOT_PUBLIC_RANGES = NOT_PUBLIC.map(([base, prefix]) => {
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return { network: (toInt(base) & mask) >>> 0, mask };
});

type Ipv4Check = { ok: true; ipv4: string } | { ok: false; reason: "malformed" | "not_public" };

export function checkIpv4(input: unknown): Ipv4Check {
  if (typeof input !== "string" || input.length > 15 || !CANONICAL_IPV4.test(input)) {
    return { ok: false, reason: "malformed" };
  }
  const value = toInt(input);
  if (NOT_PUBLIC_RANGES.some(({ network, mask }) => ((value & mask) >>> 0) === network)) {
    return { ok: false, reason: "not_public" };
  }
  return { ok: true, ipv4: input };
}

export function isPublicIpv4(input: unknown): input is string {
  return checkIpv4(input).ok;
}

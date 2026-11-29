import { randomBytes } from "node:crypto";

/**
 * What a hosted name may be, and what it may point at — pure, no I/O.
 *
 * `<label>.hosted.codefox.ai` is a name under Codefox's own zone handed to a
 * stranger. Three things here are
 * the difference between that and an open redirector for phishing pages:
 *
 *  - **the server-name rule**, so a label is a plain DNS label and nothing that
 *    reshapes a record name or a URL;
 *  - **the reserved words**, so `paypal-login-k7qa.hosted.codefox.ai` is never
 *    ours to give out;
 *  - **the public-unicast IPv4 check**, which is also the SSRF guard: the
 *    service fetches `http://<ipv4>/…` itself to verify a claim, and the
 *    address came from the caller.
 */

/** The server's local name, as `foxden cloud` stores it (contract §4). */
export const NAME_PATTERN = /^[a-z][a-z0-9-]{1,26}[a-z0-9]$/;

/** `<name>-<4 random lowercase letters>`. The suffix is what makes a label
 * unguessable in advance and never reissued. */
export const SUFFIX_LENGTH = 4;
export const LABEL_PATTERN = /^[a-z][a-z0-9-]{1,26}[a-z0-9]-[a-z]{4}$/;

/**
 * Refused anywhere inside a label — as written, and with its hyphens removed,
 * so `pay-pal` and `log-in` are the words they spell.
 *
 * The brief's sixteen, plus `logon`/`signon` (the other spellings of the
 * first two) and the brands most often impersonated beyond the three it
 * named: amazon, facebook, github, stripe, coinbase, binance, icloud,
 * outlook. Substring matching refuses a few innocent names (`riverbank`,
 * `pineapple`); a server name is free to change and a phishing label under
 * codefox.ai is not free to undo, so that trade is the right way round.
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

export type NameCheck = { ok: true; name: string } | { ok: false; reason: "malformed" | "reserved" };

/** The server-name rule: the pattern, no `--`, no reserved word. Strict — no trimming, no lowercasing. */
export function checkName(input: unknown): NameCheck {
  if (typeof input !== "string" || !NAME_PATTERN.test(input) || input.includes("--")) {
    return { ok: false, reason: "malformed" };
  }
  if (reservedWordIn(input)) return { ok: false, reason: "reserved" };
  return { ok: true, name: input };
}

/**
 * A label's shape: `<name>-<4 letters>`, no `--`. What the DNS guard and the
 * lookups accept — deliberately without the reserved list, so a word added to
 * it later never strands a name already issued (its records could not be
 * removed).
 */
export function isLabelShaped(label: unknown): label is string {
  return typeof label === "string" && LABEL_PATTERN.test(label) && !label.includes("--");
}

/** A label this service would issue today: the shape, and no reserved word anywhere in it. */
export function isValidLabel(label: unknown): label is string {
  return isLabelShaped(label) && reservedWordIn(label) === null;
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
/** Largest multiple of 26 below 256: bytes at or above it are discarded, so every letter is equally likely. */
const UNBIASED_LIMIT = 256 - (256 % LETTERS.length);

/** Four lowercase letters from the CSPRNG, by rejection sampling. */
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
 * A fresh label for an already-checked name.
 *
 * The name passed the reserved list on its own; the suffix is checked with it,
 * because four random letters can finish a word (`pay` + `palx`) or be one
 * (`bank`). Retried for that, never for a taken label — the database's unique
 * index decides that, and the caller retries on its violation.
 */
export function generateLabel(name: string, random?: (size: number) => Uint8Array): string {
  for (let attempt = 0; attempt < 32; attempt++) {
    const label = `${name}-${randomSuffix(random)}`;
    if (isValidLabel(label)) return label;
  }
  throw new Error("could not generate a label free of reserved words");
}

/** `<label>.<domain>` — the address the CLI installs under. */
export function fqdnFor(label: string, domain: string): string {
  return `${label}.${domain}`;
}

// IPv4

/**
 * Canonical dotted quad only: four decimal octets 0–255, no leading zeros, no
 * whitespace. Everything else is refused rather than normalized — `0x7f.1`,
 * `0177.0.0.1`, `127.1` and `2130706433` all mean 127.0.0.1 to some parser, and
 * a check that normalizes one way while a fetch parses another is how an SSRF
 * guard is walked around.
 */
const OCTET = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])";
const CANONICAL_IPV4 = new RegExp(`^${OCTET}(?:\\.${OCTET}){3}$`);

/**
 * Not public unicast (RFC 6890 and friends). Anything here is refused as a
 * target for a record under codefox.ai and as a target of the service's own
 * verification fetch.
 */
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

export type Ipv4Check = { ok: true; ipv4: string } | { ok: false; reason: "malformed" | "not_public" };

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

/** True only for a canonical dotted quad in public unicast space. */
export function isPublicIpv4(input: unknown): input is string {
  return checkIpv4(input).ok;
}

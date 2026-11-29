import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Capability tokens: an HMAC over a namespaced message, handed to somebody who
 * is not signed in — a signed file URL, an export download, a preview link, a
 * password proof, a recipient invite, an opt-out link, a rights link.
 *
 * Pampas had this written seven times (`file:`, `export:`, `preview:`,
 * `pwgate:`, `recipient:`/`resume:`/`stop:`, `rights:`, `honeypot:`), each with
 * its own `createHmac(...).digest("base64url")` and its own length check before
 * `timingSafeEqual`. One of those length checks going missing is a crash on
 * attacker-controlled input; this module is the one place it is written.
 *
 * ## The signed message is a WIRE FORMAT
 *
 * These tokens are in live URLs sitting in people's inboxes. The message is
 *
 *   `<namespace>:<part>:<part>…`
 *
 * with `expiresMs` appended as the last part when the token expires. Change one
 * byte and every outstanding link stops verifying. `tests/capability-token.test.ts`
 * pins the literal message and the literal signature for a known secret at every
 * prefix in use, and each product's own tests pin the URL shapes around them.
 *
 * ## The namespace is a security boundary, not a label
 *
 * All of these sign under one `APP_SECRET`. The distinct prefix is the only thing
 * stopping a `preview:` token being replayed as a `rights:` token for the same id
 * — see the cross-purpose substitution test.
 *
 * The encodings around the signature stay at the call sites, because they differ
 * on the wire: `?exp=&sig=` in a query, `<expiresMs>.<sig>` or `<id>.<sig>` in a
 * path segment. What is shared is the signing and the comparison.
 */

export type TokenPart = string | number;

export type TokenDigest = "base64url" | "hex";

export interface CapabilityTokens {
  /** The exact bytes signed — exported so tests and call sites can pin them. */
  message(parts: TokenPart[], expiresMs?: number): string;
  /** The signature for `parts` (plus `expiresMs` as a trailing part, when given). */
  mint(parts: TokenPart[], opts?: { expiresMs?: number; digest?: TokenDigest }): string;
  /** Constant-time check of a candidate signature. Never throws; false on any mismatch. */
  verify(
    parts: TokenPart[],
    signature: string | null | undefined,
    opts?: { expiresMs?: number; digest?: TokenDigest },
  ): boolean;
  /**
   * The `?exp=&sig=` shape: parses `exp`, rejects a non-integer or already-expired
   * value, then verifies the signature over `parts` + that expiry.
   */
  verifyExpiring(
    parts: TokenPart[],
    exp: string | null | undefined,
    signature: string | null | undefined,
    now?: number,
  ): boolean;
}

/**
 * `secret` may be a thunk so a product can keep reading its validated env lazily
 * (this package never reads `process.env` itself).
 */
export function createCapabilityTokens(config: {
  secret: string | (() => string);
  namespace: string;
}): CapabilityTokens {
  const { namespace } = config;
  const secretOf = () =>
    typeof config.secret === "function" ? config.secret() : config.secret;

  const message = (parts: TokenPart[], expiresMs?: number): string =>
    [namespace, ...parts, ...(expiresMs === undefined ? [] : [expiresMs])].join(":");

  const mint: CapabilityTokens["mint"] = (parts, opts) =>
    createHmac("sha256", secretOf())
      .update(message(parts, opts?.expiresMs))
      .digest(opts?.digest ?? "base64url");

  const verify: CapabilityTokens["verify"] = (parts, signature, opts) => {
    if (!signature) return false;
    const candidate = Buffer.from(signature);
    const expected = Buffer.from(mint(parts, opts));
    // The length check is not an optimisation: timingSafeEqual THROWS on a
    // length mismatch, which an attacker controls.
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  };

  return {
    message,
    mint,
    verify,
    verifyExpiring(parts, exp, signature, now = Date.now()) {
      if (!exp || !signature) return false;
      const expiresMs = Number(exp);
      if (!Number.isSafeInteger(expiresMs) || expiresMs <= now) return false;
      return verify(parts, signature, { expiresMs });
    },
  };
}

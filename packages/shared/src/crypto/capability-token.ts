import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * An HMAC over a namespaced message, for somebody not signed in: a signed file URL, a preview link, an opt-out
 * link.
 * The signed message is a WIRE FORMAT: `<namespace>:<part>:<part>…`, with `expiresMs` last when the token expires.
 * Change one byte and every link in people's inboxes stops verifying.
 * The namespace is a security boundary: all of these sign under one `APP_SECRET`, and only the prefix stops a
 * `preview:` token being replayed as a `rights:` token for the same id.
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
  /** Rejects a non-integer or already-expired `exp`, then verifies the signature over `parts` + that expiry. */
  verifyExpiring(
    parts: TokenPart[],
    exp: string | null | undefined,
    signature: string | null | undefined,
    now?: number,
  ): boolean;
}

/** `secret` may be a thunk so a product can read its validated env lazily. */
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
    // The length check is needed: timingSafeEqual THROWS on a length mismatch, which an attacker controls.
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

import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";

/**
 * What every public address shares: reading a token without ever throwing, and the rate limit, after the signature. A
 * bad link answers its page's "does not work" card, never a server error.
 */

const SHAPE = /^[A-Za-z0-9._-]{1,300}$/;

/**
 * A token from an address, decoded, or null when it is bad: a malformed `%` escape (a mail app or a hand cut it
 * short), or, unless `shape` is false, a shape outside `SHAPE`. Never throws.
 */
export function publicToken(raw: string, opts: { shape?: boolean } = {}): string | null {
  let token: string;
  try {
    token = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return opts.shape === false || SHAPE.test(token) ? token : null;
}

export const PUBLIC_LIMITS = { perToken: { max: 10, windowMs: 60_000 }, perAddress: { max: 30, windowMs: 60_000 } } as const;

/**
 * Whether a request may go on, checked AFTER its token's signature: a valid token is limited per token only (a mail
 * provider sends many readers' clicks from a few shared servers), and anything else by the address it came from.
 * `name` keeps one kind of link's counts apart from another's.
 */
export function limitAfterVerify(name: string, { valid, ip, token }: { valid: boolean; ip: string | null; token: string }): boolean {
  return valid ? rateLimitInfo(`growth-public-token:${name}`, token, PUBLIC_LIMITS.perToken).ok : rateLimitInfo(`growth-public-address:${name}`, ip ?? "unknown", PUBLIC_LIMITS.perAddress).ok;
}

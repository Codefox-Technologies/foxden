import { z } from "zod/v4";
import { appIdSchema } from "@codefox/shared/contracts/events.ts";

/** The wire contract's numbers and schemas. Nothing here reads a database, a clock or an environment. */

/** Long enough for a redirect, and no longer. */
export const AUTH_CODE_TTL_SECONDS = 60;

/** `exp - iat`. The contract's ceiling, checked again by the verifier: a two-minute proof cannot be warehoused. */
export const ASSERTION_TTL_SECONDS = 120;

const CLOCK_SKEW_SECONDS = 60;

const JWKS_CACHE_MAX_AGE_SECONDS = 300;

/**
 * Max assertion lifetime + skew + JWKS cache age. Dropping a retired key any earlier strands an assertion that
 * is still valid.
 */
export const RETIRED_KEY_GRACE_SECONDS =
  ASSERTION_TTL_SECONDS + CLOCK_SKEW_SECONDS + JWKS_CACHE_MAX_AGE_SECONDS;

export const TOKEN_RATE_LIMIT = 60;
export const TOKEN_RATE_WINDOW_MS = 60_000;

/**
 * **An error body carries one of these and nothing else**: no email, no identity id, no prose, no echo of the
 * input, or an address ends up in somebody's log.
 */
export const REFUSAL_CODES = [
  "unknown_client",
  "redirect_uri_mismatch",
  "pkce_required",
  "pkce_method_unsupported",
  "pkce_verifier_mismatch",
  "code_unknown",
  "code_expired",
  "code_replayed",
  "aud_mismatch",
  "identity_suspended",
  "org_suspended",
  "no_grant",
  "cross_org_app",
  "rate_limited",
  "server_error",
] as const;

export type RefusalCode = (typeof REFUSAL_CODES)[number];

/** RFC 7636 §4.1. The lower bound matters: a short verifier is a guessable one. */
const codeVerifierSchema = z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/);

const clientIdSchema = z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/);

export const tokenRequestSchema = z.object({
  client_id: clientIdSchema,
  code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code_verifier: codeVerifierSchema,
  /**
   * Checked when present: another audience is `aud_mismatch`, never quietly served the client's own. The
   * audience is a property of the registered client, never of the request.
   */
  audience: appIdSchema.optional(),
  /**
   * Checked when present (RFC 6749 §4.1.3): the exact URI the code was issued for. The suite's own clients send
   * none, so it is not required; PKCE binds the code to the client.
   */
  redirect_uri: z.string().min(1).max(2048).optional(),
});

/** Whole seconds, no sign, no exponent. */
const MAX_AGE = /^\d{1,5}$/;

type FreshSignIn = { ok: true; fresh: boolean } | { ok: false };

/**
 * `prompt=login` always, `max_age=<seconds>` when the last real sign-in is older. Any other `prompt` is
 * ignored; a malformed `max_age` is refused, because a product that asked for a bound must not be served
 * without one.
 * This only decides whether to ask. The product checks the assertion's `auth_time`: a browser that replays the
 * resumed URL gets the old one.
 */
export function needsFreshSignIn(
  params: URLSearchParams,
  authTime: Date | null,
  now: Date = new Date(),
): FreshSignIn {
  const rawMaxAge = params.get("max_age");
  if (rawMaxAge !== null && !MAX_AGE.test(rawMaxAge)) return { ok: false };
  if (params.get("prompt") === "login") return { ok: true, fresh: true };
  if (rawMaxAge === null) return { ok: true, fresh: false };
  // No proof of when the credential was last asked for (a Foxden portal session): any bound sends them to sign
  // in.
  if (authTime === null) return { ok: true, fresh: true };
  const maxAge = Number(rawMaxAge);
  const elapsed = Math.floor((now.getTime() - authTime.getTime()) / 1000);
  // `max_age=0` is `prompt=login`; whole seconds alone would let a sign-in under a second old satisfy it.
  return { ok: true, fresh: maxAge === 0 || elapsed > maxAge };
}

/**
 * `prompt` and `max_age` are taken off, or it would loop: `max_age=0` can never be met. The product still sees
 * how recent the sign-in was in `auth_time`.
 */
export function resumeAfterSignIn(search: string): string {
  const params = new URLSearchParams(search);
  params.delete("prompt");
  params.delete("max_age");
  const rest = params.toString();
  return rest ? `/api/authorize?${rest}` : "/api/authorize";
}

/**
 * **Exact string equality, and that is the entire function.** Never `startsWith`, a `URL` comparison or a
 * normalizing parse: `https://app.example.com.evil.test` shares a prefix, `https://app.example.com@evil.test`
 * parses to another host, and `/../` normalizes differently in each library.
 */
export function isRegisteredRedirectUri(
  candidate: string,
  registered: readonly string[],
): boolean {
  return registered.includes(candidate);
}

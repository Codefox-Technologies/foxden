import { z } from "zod/v4";
import { appIdSchema } from "@codefox/shared/contracts/events.ts";

/**
 * The frozen wire contract as code.
 *
 * Every number and every schema in this file is a line of that contract. Nothing
 * here reads a database, a clock or an environment, so the whole contract is
 * testable without any of them — and so a change to a contract value is a
 * one-line diff a reviewer can see, rather than a literal buried in a route.
 */

/** Authorization codes live 60 seconds. Long enough for a redirect, and no longer. */
export const AUTH_CODE_TTL_SECONDS = 60;

/**
 * `exp - iat` for an assertion. The contract's ceiling, enforced as policy by
 * the issuer *and* re-checked by the verifier: an assertion is a proof that a
 * human may start a session *right now*, and a two-minute proof cannot be
 * warehoused.
 */
export const ASSERTION_TTL_SECONDS = 120;

/** Tolerated clock difference between the issuer and a consuming app. */
export const CLOCK_SKEW_SECONDS = 60;

/** How long a consumer may cache the JWKS document. */
export const JWKS_CACHE_MAX_AGE_SECONDS = 300;

/**
 * How long a retired key stays in the published JWKS.
 *
 * `max assertion lifetime + skew + JWKS cache age`, exactly as the contract
 * states. Dropping a retired key any earlier would strand an assertion that is
 * still valid, held by a consumer whose cached JWKS no longer contains the key
 * that signed it — which looks like an outage and is really a subtraction
 * nobody did.
 */
export const RETIRED_KEY_GRACE_SECONDS =
  ASSERTION_TTL_SECONDS + CLOCK_SKEW_SECONDS + JWKS_CACHE_MAX_AGE_SECONDS;

/** `POST /api/token` attempts allowed per `client_id` per {@link TOKEN_RATE_WINDOW_MS}. */
export const TOKEN_RATE_LIMIT = 60;
export const TOKEN_RATE_WINDOW_MS = 60_000;

/**
 * The contract's complete list, in its order.
 *
 * **An error body carries one of these and nothing else** — no email, no
 * identity id, no reason prose, no echo of the input. A refusal is a fact about
 * a request, and a fact about a request needs no free text; a `reason` field
 * that accepts a sentence is a field that eventually carries an address into
 * somebody's log aggregator. `assertion.test.ts` greps the serialized body for
 * payload content, because a convention that is only written down is a
 * convention that drifts.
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

/**
 * A `code_challenge` for S256 is `BASE64URL(SHA256(v))`: 32 bytes, so exactly
 * 43 unpadded base64url characters. Pinning the length and alphabet rejects
 * `=`-padded and truncated challenges at the door — the same leniency that
 * makes `Buffer.from(s, 'base64url')` accept trailing junk would otherwise let
 * two spellings of one challenge exist.
 */
const codeChallengeSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/, "pkce_required");

/**
 * PKCE verifiers are 43–128 unreserved characters (RFC 7636 §4.1). The lower
 * bound is the security-relevant half: a short verifier is a guessable one.
 */
const codeVerifierSchema = z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/);

const clientIdSchema = z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/);

/**
 * `GET /api/authorize`.
 *
 * `code_challenge_method` is **required and must be exactly `S256`**. An absent
 * method does not default: defaulting is how PKCE gets downgraded, because the
 * value a server picks for you is the value an attacker wanted. `plain` is
 * refused for the same reason — under `plain` the challenge *is* the verifier,
 * so anyone who saw the authorize URL can redeem the code.
 *
 * The two are separate schemas so the refusal codes stay distinguishable:
 * absent → `pkce_required`, present-but-wrong → `pkce_method_unsupported`.
 */
export const authorizeParamsSchema = z.object({
  client_id: clientIdSchema,
  redirect_uri: z.string().min(1).max(2048),
  state: z.string().min(1).max(2048),
  code_challenge: codeChallengeSchema,
  code_challenge_method: z.literal("S256"),
});

/** `POST /api/token`, server-to-server. */
export const tokenRequestSchema = z.object({
  client_id: clientIdSchema,
  code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code_verifier: codeVerifierSchema,
  /**
   * Optional, and checked when present: a client asking for an audience its
   * registration does not cover is refused with `aud_mismatch` rather than
   * quietly served the audience it was entitled to. Omitting it is normal —
   * the audience is a property of the registered client, never of the request.
   */
  audience: appIdSchema.optional(),
});

/** `max_age`: whole seconds, no sign, no exponent; a day at most is plenty for any product's window. */
const MAX_AGE = /^\d{1,5}$/;

export type FreshSignIn = { ok: true; fresh: boolean } | { ok: false };

/**
 * Must this authorize request send the person through a sign-in again, although Admin already knows them?
 *
 * OpenID Connect's two ways of asking, both optional, so a product from before amendment S4 sends neither and
 * nothing changes for it: `prompt=login` (always) and `max_age=<seconds>` (when the last real sign-in here,
 * `authTime`, is older than that). Any other `prompt` value is ignored, as before; a malformed `max_age` is
 * refused, because a product that asked for a bound must not be served without one.
 *
 * This only decides whether to ask. What a product accepts is the assertion's `auth_time`, checked on its side:
 * a browser that skips the sign-in and replays the resumed URL gets a code whose `auth_time` is the old one.
 */
export function needsFreshSignIn(
  params: URLSearchParams,
  authTime: Date | null,
  now: Date = new Date(),
): FreshSignIn {
  const rawMaxAge = params.get("max_age");
  if (rawMaxAge !== null && !MAX_AGE.test(rawMaxAge)) return { ok: false };
  if (params.get("prompt") === "login") return { ok: true, fresh: true };
  if (rawMaxAge === null || authTime === null) return { ok: true, fresh: false };
  const elapsed = Math.floor((now.getTime() - authTime.getTime()) / 1000);
  return { ok: true, fresh: elapsed > Number(rawMaxAge) };
}

/**
 * The authorize request a sign-in resumes, with `prompt` and `max_age` taken off. The sign-in that answers them
 * has just happened, so asking again would loop (`max_age=0` can never be met by a person who takes a second to
 * sign in); the product still sees how recent it was in `auth_time`.
 */
export function resumeAfterSignIn(search: string): string {
  const params = new URLSearchParams(search);
  params.delete("prompt");
  params.delete("max_age");
  const rest = params.toString();
  return rest ? `/api/authorize?${rest}` : "/api/authorize";
}

/**
 * Is `candidate` one of this client's registered redirect URIs?
 *
 * **Exact string equality, and that is the entire function.** Not `startsWith`,
 * not a `URL` comparison, not a normalizing parse — every one of those has been
 * somebody's open redirect. `https://app.example.com.evil.test` shares a prefix
 * with `https://app.example.com`, `https://app.example.com@evil.test` parses to
 * a different host than it reads as, and `https://app.example.com/../../x`
 * normalizes differently in three libraries. A registered string either is the
 * requested string or it is not.
 */
export function isRegisteredRedirectUri(
  candidate: string,
  registered: readonly string[],
): boolean {
  return registered.includes(candidate);
}

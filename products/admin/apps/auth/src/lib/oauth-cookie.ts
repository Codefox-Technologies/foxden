import { oauthCookieOptions as sharedOauthCookieOptions, unpackState } from "@codefox/shared/auth/oauth-state-cookie.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { env } from "@/config/env";

/**
 * The short-lived cookie that carries `state`, `nonce`, the PKCE verifier
 * (Microsoft only) and the post-login destination across the provider redirect.
 * Google and Microsoft share it: one sign-in is in flight per browser.
 *
 * They live in **one** cookie, not several. Several cookies can arrive
 * partially — a browser dropping one, a proxy stripping one, a user with a
 * cookie limit — and a callback holding a state but no nonce has to decide
 * whether to proceed. One cookie makes that state unrepresentable: it either
 * parses whole or it does not, and "does not" is refused.
 *
 * Contents are **not** secret and are not signed. `state` and `nonce` are
 * random values whose only job is to be compared against what comes back; an
 * attacker who can read or write this cookie already controls the browser, and
 * signing it would protect nothing that `httpOnly` does not.
 */

export const OAUTH_COOKIE = "codefox_oauth";

export interface OauthState {
  state: string;
  nonce: string;
  /** The PKCE secret. Entra's flow sends a challenge; Google's does not. */
  verifier?: string;
  /** Same-origin relative path, already validated by the start route. */
  next: string | null;
  /**
   * `photo` when the flow is the profile page's photo import, not a sign-in: the callback then imports the
   * account's picture for `identityId` (who was signed in when it started, and must still be) and signs nobody in.
   */
  purpose?: "photo";
  identityId?: string;
}

export function packOauthState(value: OauthState): string {
  return JSON.stringify(value);
}

/**
 * Parse the cookie back, returning `null` on anything unexpected. `state` and
 * `nonce` go through the suite's `unpackState` (type and non-emptiness checked,
 * so `{"state":null}` never feeds `statesMatch(null, null)`); the two optional
 * fields are this console's own. `next` is re-validated with `safeReturnPath`
 * on the way out — the cheap check belongs at both ends of a value that becomes
 * a redirect.
 */
export function unpackOauthState(raw: string | undefined): OauthState | null {
  const base = unpackState(raw, ["state", "nonce"]);
  if (!base) return null;
  const { verifier, next, purpose, identityId } = JSON.parse(raw!) as Record<string, unknown>;
  // Absent is fine (Google); present but not a non-empty string is not.
  if (verifier !== undefined && (typeof verifier !== "string" || !verifier)) return null;
  // A photo import names whose photo it is; anything else that claims to be one is refused whole.
  if (purpose !== undefined && (purpose !== "photo" || typeof identityId !== "string" || !identityId)) return null;
  return {
    ...base,
    ...(verifier ? { verifier } : {}),
    next: safeReturnPath(next),
    ...(purpose === "photo" ? { purpose: "photo" as const, identityId: identityId as string } : {}),
  };
}

/** `lax`, httpOnly, ten minutes — the suite's state-cookie budget. */
export function oauthCookieOptions() {
  return sharedOauthCookieOptions(env().APP_ORIGIN.startsWith("https://"));
}

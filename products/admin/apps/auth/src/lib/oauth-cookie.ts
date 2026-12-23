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
  /**
   * The token of the invitation whose page started this sign-in. The callback refuses an account that is not the
   * address it was issued to (`modules/signin/invitation-address.ts`). Not secret from this browser: it came from
   * the address bar.
   */
  invite?: string;
}

/** An invitation token as this console mints them (base64url), and nothing longer than a token could be. */
const INVITE_TOKEN = /^[A-Za-z0-9_-]{1,128}$/;

/** The `invite` a start route was given, when it is shaped like a token; anything else is no invitation. */
export function inviteToken(value: unknown): string | undefined {
  return typeof value === "string" && INVITE_TOKEN.test(value) ? value : undefined;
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
  const { verifier, next, purpose, identityId, invite } = JSON.parse(raw!) as Record<string, unknown>;
  // Absent is fine (Google); present but not a non-empty string is not.
  if (verifier !== undefined && (typeof verifier !== "string" || !verifier)) return null;
  // A photo import names whose photo it is; anything else that claims to be one is refused whole.
  if (purpose !== undefined && (purpose !== "photo" || typeof identityId !== "string" || !identityId)) return null;
  return {
    ...base,
    ...(verifier ? { verifier } : {}),
    next: safeReturnPath(next),
    ...(purpose === "photo" ? { purpose: "photo" as const, identityId: identityId as string } : {}),
    ...(inviteToken(invite) ? { invite: invite as string } : {}),
  };
}

/** `lax`, httpOnly, ten minutes — the suite's state-cookie budget. */
export function oauthCookieOptions() {
  return sharedOauthCookieOptions(env().APP_ORIGIN.startsWith("https://"));
}

/**
 * The Google account this browser last signed in with. The start route asks Google for it by
 * `login_hint`, so a returning person is not made to pick, and without it Google shows its account picker instead of
 * taking whichever account the browser has open first, which may be one this workspace's Google app refuses.
 * Not secret from this browser: it is the address the person just signed in as. "Use a different Google account"
 * still shows the picker.
 */
export const GOOGLE_ACCOUNT_COOKIE = "codefox_google_account";

const ACCOUNT = /^[^\s@<>"',;]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}$/;

/** The remembered address when it is shaped like one; anything else is no account. */
export function rememberedAccount(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 254 && ACCOUNT.test(value) ? value.toLowerCase() : undefined;
}

/** A sign-in that ended in a session, judged by where its callback sends the browser: not back to a refusal. */
export function signedIn(location: string | null): boolean {
  if (!location) return false;
  const path = new URL(location, "http://x").pathname;
  return !path.startsWith("/signin") && !path.startsWith("/invite/");
}

/** `lax`, httpOnly, a year: long enough that a person picks their account once. */
export function accountCookieOptions() {
  return { ...oauthCookieOptions(), maxAge: 365 * 24 * 60 * 60 };
}

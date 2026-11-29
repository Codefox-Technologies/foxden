import { relayAuthorizeUrl, relayRedirectUri } from "@codefox/shared/integrations/relay.ts";
import {
  GOOGLE_AUTHORIZE_ENDPOINT,
  GOOGLE_TOKEN_ENDPOINT,
  authorizeUrl as buildAuthorizeUrl,
  exchangeCode as exchangeAuthorizationCode,
  refreshAccessToken as refreshAuthorizationToken,
  type OAuthClient,
  type TokenSet,
} from "@codefox/shared/integrations/oauth";
import { GOOGLE_SIGN_IN_SCOPES, googleScopesFor } from "@codefox/shared/integrations/scopes";
import { deriveToken, safeEqual } from "@/common/crypto";
import { env, features } from "@/config/env";

/**
 * Google OAuth plumbing (fetch-based, no SDK — the token dance is two
 * POSTs). Pattern ported from arctic's lib/calendar.ts.
 */

const TOKEN_ENDPOINT = GOOGLE_TOKEN_ENDPOINT;

/**
 * Base scopes: identity + read-only Gmail and Calendar. People/Directory
 * scopes ride along so the photo import works from the same connection;
 * all read-only, consented once.
 *
 * Sign-in only asks for identity and nothing else. `profile` is what puts
 * `name` in the id_token, and a first sign-in names the new account with it
 * (failing that, after its address).
 */
function googleScopes(): string[] {
  if (features.googleSignInOnly()) return [...GOOGLE_SIGN_IN_SCOPES];
  return googleScopesFor(["gmail", "calendar", "directory"]);
}

function redirectUri(): string {
  return relayRedirectUri(env(), "fennec.google", `${env().APP_ORIGIN}/api/integrations/google/callback`);
}

/**
 * Both flows share one redirect URI, so the state has to say which one it is:
 *
 *   connect: an already-signed-in user grants Gmail/Calendar. Subject is
 *             their user id, and the callback finishes only for that
 *             user's own session.
 *   login:   nobody is signed in yet. Subject is a random nonce that makes
 *             the state unguessable and, held in the starting browser's
 *             cookie too, binds it to that browser; identity comes from the
 *             id_token Google returns, never from the state.
 *
 * Keeping login's subject opaque matters: if the state carried a user id, a
 * forged state would name the account to sign in as.
 */
type OAuthFlow = "connect" | "login";

/** Signed `{flow}.{subject}.{ts}.{sig}` so the callback can trust the flow. */
export function signState(flow: OAuthFlow, subject: string): string {
  const ts = Date.now().toString(36);
  const sig = deriveToken(`${flow}.${subject}.${ts}`, "google-oauth-state");
  return `${flow}.${subject}.${ts}.${sig}`;
}

interface OAuthState {
  flow: OAuthFlow;
  subject: string;
}

export function verifyState(state: string | null, maxAgeMs = 15 * 60_000): OAuthState | null {
  if (!state) return null;
  const parts = state.split(".");
  if (parts.length !== 4) return null;
  const [flow, subject, ts, sig] = parts as [string, string, string, string];
  if (flow !== "connect" && flow !== "login") return null;
  const expected = deriveToken(`${flow}.${subject}.${ts}`, "google-oauth-state");
  if (!safeEqual(expected, sig)) return null;
  const age = Date.now() - parseInt(ts, 36);
  if (!Number.isFinite(age) || age < 0 || age > maxAgeMs) return null;
  return { flow, subject };
}

/**
 * `prompt` differs by flow. Connect forces the consent screen so Google is
 * guaranteed to return a refresh token. Login uses select_account, which is
 * silent for a returning user — asking for full consent on every sign-in
 * would defeat the point. Google then only returns a refresh token on the
 * very first authorization, which is why the login callback treats storing
 * the connection as best-effort rather than a precondition for signing in.
 *
 * Sign-in only wants no refresh token at all, so it asks for online access:
 * there is nothing for a stored grant to read.
 */
export function authorizeUrl(opts: { flow: OAuthFlow; subject: string }): string {
  return relayAuthorizeUrl(env(), "fennec.google", buildAuthorizeUrl({
    endpoint: GOOGLE_AUTHORIZE_ENDPOINT,
    clientId: env().GOOGLE_CLIENT_ID!,
    redirectUri: redirectUri(),
    scopes: googleScopes(),
    state: signState(opts.flow, opts.subject),
    extra: {
      access_type: features.googleSignInOnly() ? "online" : "offline",
      prompt: opts.flow === "connect" ? "consent" : "select_account",
    },
  }));
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  id_token?: string;
  scope?: string;
}

// Google's token endpoint answers in well under a second; without a deadline a
// hung socket sits on undici's 300s default, blocking a sign-in request or (for
// the refresh path) a worker slot for five minutes. 15s is generous for it.
const TOKEN_TIMEOUT_MS = 15_000;

function client(): OAuthClient {
  return {
    label: "Google",
    tokenEndpoint: TOKEN_ENDPOINT,
    clientId: env().GOOGLE_CLIENT_ID!,
    clientSecret: env().GOOGLE_CLIENT_SECRET!,
    redirectUri: redirectUri(),
    timeoutMs: TOKEN_TIMEOUT_MS,
  };
}

/** The shared token set in the snake_case shape this product's callers read. */
function asResponse(t: TokenSet): TokenResponse {
  return {
    access_token: t.accessToken,
    refresh_token: t.refreshToken,
    expires_in: Math.max(0, Math.round((new Date(t.tokenExpiry).getTime() - Date.now()) / 1000)),
    id_token: t.idToken,
    scope: t.grantedScopes.join(" ") || undefined,
  };
}

export async function exchangeCode(code: string): Promise<TokenResponse> {
  return asResponse(await exchangeAuthorizationCode(client(), code));
}

export async function refreshAccessToken(refreshToken: string): Promise<TokenResponse> {
  return asResponse(await refreshAuthorizationToken(client(), refreshToken));
}

export interface IdTokenClaims {
  email: string;
  /** Google has verified the user controls this address. */
  emailVerified: boolean;
  /** Workspace hosted domain. Absent for consumer (@gmail.com) accounts. */
  hd: string | null;
  name: string | null;
  /** Google's stable per-account identifier. Used only to report the
   *  identity link to Codefox Auth's access feed (`modules/access/link.ts`) —
   *  nothing in this app keys a lookup on it. */
  sub: string | null;
}

/**
 * Decode the id_token payload.
 *
 * The signature is deliberately not checked: this token came back on our own
 * server-to-server POST to Google's token endpoint over TLS, authenticated
 * with our client secret. Google documents that case as exempt — there is no
 * untrusted hop for an attacker to substitute a token on. (An id_token
 * arriving from a *browser*, e.g. One Tap, would have to be verified.)
 */
export function claimsFromIdToken(idToken: string | undefined): IdTokenClaims | null {
  if (!idToken) return null;
  try {
    const payload = idToken.split(".")[1];
    if (!payload) return null;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      email?: string;
      email_verified?: boolean | string;
      hd?: string;
      name?: string;
      sub?: string;
    };
    const email = claims.email?.trim().toLowerCase();
    if (!email) return null;
    return {
      email,
      // Google has historically serialized this as both a bool and a string.
      emailVerified: claims.email_verified === true || claims.email_verified === "true",
      hd: claims.hd?.trim().toLowerCase() ?? null,
      name: claims.name?.trim() || null,
      sub: claims.sub?.trim() || null,
    };
  } catch {
    return null;
  }
}

/** Back-compat shim for the connect flow, which only needs the address. */
export function emailFromIdToken(idToken: string | undefined): string | null {
  return claimsFromIdToken(idToken)?.email ?? null;
}

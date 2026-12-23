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

const TOKEN_ENDPOINT = GOOGLE_TOKEN_ENDPOINT;

/**
 * Read-only, consented once. Sign-in only asks for identity and nothing else. `profile` puts `name` in the
 * id_token, which names a new account.
 */
function googleScopes(): string[] {
  if (features.googleSignInOnly()) return [...GOOGLE_SIGN_IN_SCOPES];
  return googleScopesFor(["gmail", "calendar", "directory"]);
}

function redirectUri(): string {
  return relayRedirectUri(env(), "fennec.google", `${env().APP_ORIGIN}/api/integrations/google/callback`);
}

/**
 * Both flows share one redirect URI, so the state says which it is. connect: the subject is the signed-in
 * user's id, and the callback finishes only for that user's own session. login: the subject is a random
 * nonce, also held in the starting browser's cookie; the identity comes from the id_token, never from the
 * state, or a forged state could name the account to sign in as.
 */
type OAuthFlow = "connect" | "login";

/** Signed `{flow}.{subject}.{ts}.{sig}`, so the callback can trust the flow. */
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
 * Connect forces the consent screen, so Google returns a refresh token. Login uses select_account, and
 * Google then returns one only on the very first authorization, so the login callback must not require it.
 * Sign-in only asks for online access: no grant is stored.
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

// Without a deadline a hung socket sits on undici's 300s default, blocking a sign-in or a worker slot.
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
  /**
   * Google's stable id for the account. Only reported to Codefox Auth's access feed
   * (`modules/access/link.ts`); nothing here looks anyone up by it.
   */
  sub: string | null;
}

/**
 * The signature is deliberately not checked: this token came back on our own server-to-server POST to
 * Google's token endpoint, over TLS and with our client secret. One arriving from a browser would have to
 * be verified.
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
      // Google has sent this as both a boolean and a string.
      emailVerified: claims.email_verified === true || claims.email_verified === "true",
      hd: claims.hd?.trim().toLowerCase() ?? null,
      name: claims.name?.trim() || null,
      sub: claims.sub?.trim() || null,
    };
  } catch {
    return null;
  }
}

export function emailFromIdToken(idToken: string | undefined): string | null {
  return claimsFromIdToken(idToken)?.email ?? null;
}

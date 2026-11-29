import { relayAuthorizeUrl } from "@codefox/shared/integrations/relay.ts";
import { decodeIdTokenClaims } from "@codefox/shared/auth/oidc.ts";
import {
  authorizeUrl as buildAuthorizeUrl,
  clientCredentialsToken,
  exchangeCode as exchangeAuthorizationCode,
  refreshAccessToken as refreshAuthorizationToken,
  type OAuthClient,
  type TokenSet,
} from "@codefox/shared/integrations/oauth";
import { microsoftAuthorizeEndpoint, microsoftTokenEndpoint } from "@codefox/shared/integrations/config";
import { GRAPH_ORIGIN } from "@codefox/shared/integrations/graph-api";
import { microsoftScopesFor } from "@codefox/shared/integrations/scopes";
import { deriveToken, safeEqual } from "@/common/crypto";
import { env, microsoftMailConfig } from "@/config/env";

/**
 * Microsoft 365 OAuth plumbing for the Outlook mail and calendar grant
 * (delegated, fetch-based, no SDK), the twin of `google/oauth.ts`'s connect
 * flow. Sign-in with Microsoft is a different flow (`@codefox/shared/auth/entra`
 * and `/api/auth/entra/*`) with no Graph scopes at all; this one is asked only
 * by a person already signed in, from Settings → Integrations.
 *
 * The Entra registration is the one sign-in uses (ENTRA_CLIENT_ID/SECRET and
 * ENTRA_ALLOWED_TENANTS); what it needs on top is this redirect URI and the
 * four delegated permissions below, all user-consentable unless the tenant has
 * switched user consent off (AADSTS65001 / AADSTS90094: an administrator grants
 * them once). The protocol (authorize URL, exchange, refresh) is the shared
 * client's, `@codefox/shared/integrations/oauth`, whose `OAuthTokenError` keeps
 * Entra's body (and its AADSTS code) verbatim; the state and the tenant check
 * below are Fennec's own.
 */

/**
 * Read-only, like Google's. `offline_access` is the refresh token; `User.Read`
 * is what lets the callback ask Graph `/me` for the mailbox's own address, which
 * is the address mail and attendee rows carry (the id_token may only hold a UPN).
 */
export const MICROSOFT_SCOPES = microsoftScopesFor(["mail", "calendar", "directory"]);

function config() {
  const c = microsoftMailConfig();
  if (!c) throw new Error("Microsoft 365 is not configured (ENTRA_CLIENT_ID/ENTRA_CLIENT_SECRET/ENTRA_ALLOWED_TENANTS)");
  return c;
}

/**
 * Signed `connect.{userId}.{ts}.{sig}`, the shape Google's state has, under
 * its own key purpose so a Google state never verifies here. Connect is the
 * only flow: Microsoft sign-in has its own routes and its own cookie.
 */
export function signState(userId: string): string {
  const ts = Date.now().toString(36);
  const sig = deriveToken(`connect.${userId}.${ts}`, "microsoft-oauth-state");
  return `connect.${userId}.${ts}.${sig}`;
}

/** The user id the state was signed for, or null when it is forged, malformed or older than 15 minutes. */
export function verifyState(state: string | null, maxAgeMs = 15 * 60_000): string | null {
  if (!state) return null;
  const parts = state.split(".");
  if (parts.length !== 4) return null;
  const [flow, subject, ts, sig] = parts as [string, string, string, string];
  if (flow !== "connect" || !subject) return null;
  const expected = deriveToken(`${flow}.${subject}.${ts}`, "microsoft-oauth-state");
  if (!safeEqual(expected, sig)) return null;
  const age = Date.now() - parseInt(ts, 36);
  if (!Number.isFinite(age) || age < 0 || age > maxAgeMs) return null;
  return subject;
}

/** `prompt=consent` for the reason Google's connect forces it: a refresh token, every time. */
export function authorizeUrl(userId: string): string {
  const c = config();
  return relayAuthorizeUrl(env(), "fennec.microsoft", buildAuthorizeUrl({
    endpoint: microsoftAuthorizeEndpoint(c.tenantSegment),
    clientId: c.clientId,
    redirectUri: c.redirectUri,
    scopes: MICROSOFT_SCOPES,
    state: signState(userId),
    extra: { response_mode: "query", prompt: "consent" },
  }));
}

export interface MicrosoftTokenResponse {
  access_token: string;
  /** Entra ROTATES this: every refresh answer carries a new one, and the old one dies. */
  refresh_token?: string;
  expires_in: number;
  id_token?: string;
  scope?: string;
}

const TOKEN_TIMEOUT_MS = 15_000;

function client(): OAuthClient {
  const c = config();
  return {
    label: "Microsoft",
    tokenEndpoint: microsoftTokenEndpoint(c.tenantSegment),
    clientId: c.clientId,
    clientSecret: c.clientSecret,
    redirectUri: c.redirectUri,
    timeoutMs: TOKEN_TIMEOUT_MS,
  };
}

/** The shared token set in the snake_case shape `connection.ts` and the callback read, as Google's does. */
function asResponse(t: TokenSet): MicrosoftTokenResponse {
  return {
    access_token: t.accessToken,
    refresh_token: t.refreshToken,
    expires_in: Math.max(0, Math.round((new Date(t.tokenExpiry).getTime() - Date.now()) / 1000)),
    id_token: t.idToken,
    scope: t.grantedScopes.join(" ") || undefined,
  };
}

export async function exchangeCode(code: string): Promise<MicrosoftTokenResponse> {
  return asResponse(await exchangeAuthorizationCode(client(), code));
}

export async function refreshAccessToken(refreshToken: string): Promise<MicrosoftTokenResponse> {
  return asResponse(await refreshAuthorizationToken(client(), refreshToken));
}

let appToken: { accessToken: string; expiresAt: number } | null = null;

/**
 * The app's own Graph token (client credentials), for the mailboxes the rollup
 * reads with nobody's consent (`microsoftApplicationMail`). In memory only, until
 * a minute before it lapses: it opens every mailbox the app was granted, so it
 * is never stored, and `/.default` asks for what the tenant granted and no more.
 */
export async function applicationToken(): Promise<string> {
  if (appToken && appToken.expiresAt > Date.now()) return appToken.accessToken;
  const { accessToken, tokenExpiry } = await clientCredentialsToken(client(), `${GRAPH_ORIGIN}/.default`);
  appToken = { accessToken, expiresAt: Date.parse(tokenExpiry) - 60_000 };
  return accessToken;
}

/** Entra's claims are a superset of the OIDC shape (`tid`, `preferred_username`, `upn`). */
function claimsOf(idToken: string | undefined): Record<string, unknown> | null {
  return idToken ? (decodeIdTokenClaims(idToken) as Record<string, unknown> | null) : null;
}

/**
 * The directory the granted mailbox lives in, when it is one this instance
 * admits, else null. The id_token came back on our own server-to-server POST
 * with our client secret, so its signature is not checked (the reasoning
 * `claimsFromIdToken` gives for Google). With one allowed tenant the authority
 * already refused everyone else; with several this is the check that does.
 */
export function allowedTenantOf(idToken: string | undefined, allowedTenants: readonly string[]): string | null {
  const claims = claimsOf(idToken);
  const tid = typeof claims?.tid === "string" ? claims.tid.trim().toLowerCase() : "";
  return tid && allowedTenants.includes(tid) ? tid : null;
}

/** The address claims carry, as a fallback to Graph `/me`. */
export function emailFromIdToken(idToken: string | undefined): string | null {
  const claims = claimsOf(idToken);
  for (const key of ["email", "preferred_username", "upn"]) {
    const v = claims?.[key];
    if (typeof v === "string" && v.includes("@")) return v.trim().toLowerCase();
  }
  return null;
}

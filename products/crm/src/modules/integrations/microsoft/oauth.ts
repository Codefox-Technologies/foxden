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
 * The mail and calendar grant, asked only by a person already signed in; Microsoft sign-in is a separate
 * flow with no Graph scopes. It uses the sign-in's Entra registration, which also needs this redirect URI
 * and the delegated permissions below. Where the tenant has switched user consent off (AADSTS65001 /
 * AADSTS90094), an administrator grants them once.
 */

/**
 * Read-only. `offline_access` is the refresh token; `User.Read` lets the callback ask Graph `/me` for the
 * mailbox's own address, because the id_token may only hold a UPN.
 */
export const MICROSOFT_SCOPES = microsoftScopesFor(["mail", "calendar", "directory"]);

function config() {
  const c = microsoftMailConfig();
  if (!c) throw new Error("Microsoft 365 is not configured (ENTRA_CLIENT_ID/ENTRA_CLIENT_SECRET/ENTRA_ALLOWED_TENANTS)");
  return c;
}

/** `connect.{userId}.{ts}.{sig}`, under its own key purpose, so a Google state never verifies here. */
export function signState(userId: string): string {
  const ts = Date.now().toString(36);
  const sig = deriveToken(`connect.${userId}.${ts}`, "microsoft-oauth-state");
  return `connect.${userId}.${ts}.${sig}`;
}

/** The user id, or null when it is forged, malformed or older than 15 minutes. */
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

/** `prompt=consent`, so a refresh token comes back every time. */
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
  /** Entra rotates this: every refresh answer carries a new one, and the old one dies. */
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

/** In the snake_case `connection.ts` and the callback read. */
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
 * For the mailboxes the rollup reads with nobody's own consent (`microsoftApplicationMail`). It opens
 * every mailbox the app was granted, so it is kept in memory only and never stored.
 */
export async function applicationToken(): Promise<string> {
  if (appToken && appToken.expiresAt > Date.now()) return appToken.accessToken;
  const { accessToken, tokenExpiry } = await clientCredentialsToken(client(), `${GRAPH_ORIGIN}/.default`);
  appToken = { accessToken, expiresAt: Date.parse(tokenExpiry) - 60_000 };
  return accessToken;
}

function claimsOf(idToken: string | undefined): Record<string, unknown> | null {
  return idToken ? (decodeIdTokenClaims(idToken) as Record<string, unknown> | null) : null;
}

/**
 * Null when this instance does not admit that directory. The signature is not checked: the id_token came
 * back on our own server-to-server POST with our client secret. With several allowed tenants this is the
 * only check that refuses the others.
 */
export function allowedTenantOf(idToken: string | undefined, allowedTenants: readonly string[]): string | null {
  const claims = claimsOf(idToken);
  const tid = typeof claims?.tid === "string" ? claims.tid.trim().toLowerCase() : "";
  return tid && allowedTenants.includes(tid) ? tid : null;
}

/** A fallback to Graph `/me`. */
export function emailFromIdToken(idToken: string | undefined): string | null {
  const claims = claimsOf(idToken);
  for (const key of ["email", "preferred_username", "upn"]) {
    const v = claims?.[key];
    if (typeof v === "string" && v.includes("@")) return v.trim().toLowerCase();
  }
  return null;
}

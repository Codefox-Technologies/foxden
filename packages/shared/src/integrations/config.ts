/**
 * One config shape per provider, read from the suite's one set of env keys.
 *
 * Google: `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`. Microsoft: the Entra
 * registration the sign-in already uses, `ENTRA_CLIENT_ID` / `ENTRA_CLIENT_SECRET`
 * (one app registration serves sign-in and the Graph connect; a second one is a
 * second thing to set up and to expire). Both are suite facts
 * (`env/suite.ts`), set once with `foxden suite set`.
 *
 * Products take the old spellings (`AUTH_GOOGLE_ID`, `AUTH_MICROSOFT_ID`) through
 * `env/retired.ts` before they get here, so this reads canonical keys only.
 *
 * No `process.env`: the environment is an argument.
 */
import { GOOGLE_AUTHORIZE_ENDPOINT, GOOGLE_TOKEN_ENDPOINT, type OAuthClient } from "./oauth.ts";

type Env = Record<string, string | undefined>;

const clean = (v: string | undefined): string | undefined => {
  const t = v?.trim();
  return t ? t : undefined;
};

export interface GoogleConnectConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/** The Google client, or null unless both halves are set. */
export function googleConnectConfig(env: Env, redirectUri: string): GoogleConnectConfig | null {
  const clientId = clean(env.GOOGLE_CLIENT_ID);
  const clientSecret = clean(env.GOOGLE_CLIENT_SECRET);
  return clientId && clientSecret ? { clientId, clientSecret, redirectUri } : null;
}

export function googleOAuthClient(config: GoogleConnectConfig, extra: { fetch?: typeof fetch; timeoutMs?: number } = {}): OAuthClient {
  return {
    label: "Google",
    tokenEndpoint: GOOGLE_TOKEN_ENDPOINT,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectUri: config.redirectUri,
    ...extra,
  };
}

export { GOOGLE_AUTHORIZE_ENDPOINT };

export const MICROSOFT_LOGIN_ORIGIN = "https://login.microsoftonline.com";

export interface MicrosoftConnectConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** The authority path segment: a tenant id, or `organizations`. */
  tenantSegment: string;
  /** Lowercased tenant ids sign-in admits; empty when none is set (the connect flow does not need them). */
  allowedTenants: string[];
}

/**
 * The Microsoft registration, or null unless the client pair is set.
 *
 * The authority is a pinned tenant when there is exactly one to pin
 * (`MICROSOFT_TENANT`, else a lone `ENTRA_ALLOWED_TENANTS` entry), so Microsoft
 * turns an outsider away at its own page; otherwise `organizations`. Callers
 * that admit people (Fennec) pass `requireAllowedTenants` and get null for an
 * empty list: the `organizations` authority mints a token for any work tenant,
 * so no list means off, never everyone.
 */
export function microsoftConnectConfig(
  env: Env,
  redirectUri: string,
  opts: { requireAllowedTenants?: boolean } = {},
): MicrosoftConnectConfig | null {
  const clientId = clean(env.ENTRA_CLIENT_ID);
  const clientSecret = clean(env.ENTRA_CLIENT_SECRET);
  if (!clientId || !clientSecret) return null;
  const allowedTenants = (env.ENTRA_ALLOWED_TENANTS ?? "")
    .split(/[,\s]+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  if (opts.requireAllowedTenants && allowedTenants.length === 0) return null;
  const pinned = clean(env.MICROSOFT_TENANT) ?? (allowedTenants.length === 1 ? allowedTenants[0] : undefined);
  return { clientId, clientSecret, redirectUri, tenantSegment: pinned ?? "organizations", allowedTenants };
}

export function microsoftAuthorizeEndpoint(tenantSegment: string): string {
  return `${MICROSOFT_LOGIN_ORIGIN}/${tenantSegment}/oauth2/v2.0/authorize`;
}

export function microsoftTokenEndpoint(tenantSegment: string): string {
  return `${MICROSOFT_LOGIN_ORIGIN}/${tenantSegment}/oauth2/v2.0/token`;
}

export function microsoftOAuthClient(config: MicrosoftConnectConfig, extra: { fetch?: typeof fetch; timeoutMs?: number } = {}): OAuthClient {
  return {
    label: "Microsoft",
    tokenEndpoint: microsoftTokenEndpoint(config.tenantSegment),
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectUri: config.redirectUri,
    ...extra,
  };
}

/** What Admin's Setup page prints for a provider: configured or missing, and what is off while it is missing. */
export interface ProviderStatus {
  provider: "google" | "microsoft";
  configured: boolean;
  /** The env keys still missing, by canonical name. */
  missing: string[];
}

export function providerStatus(env: Env): { google: ProviderStatus; microsoft: ProviderStatus } {
  const missing = (keys: string[]) => keys.filter((k) => !clean(env[k]));
  const g = missing(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]);
  const m = missing(["ENTRA_CLIENT_ID", "ENTRA_CLIENT_SECRET"]);
  return {
    google: { provider: "google", configured: g.length === 0, missing: g },
    microsoft: { provider: "microsoft", configured: m.length === 0, missing: m },
  };
}

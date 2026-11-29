/**
 * The OAuth `/oauth/authorize` request, read and validated the same way by every
 * suite MCP server. Corsac and Fennec had this verbatim in their consent pages;
 * only the markup differs between them (CSS Modules vs Tailwind), so only the
 * markup stays there.
 *
 * The refusal strings are the page's user-visible copy, which is why they live
 * with the rule that produces them: a consent screen that says "not registered"
 * for one reason and something vaguer for another teaches an attacker which of
 * the six checks they tripped.
 *
 * The redirect_uri check is `matchesRegisteredMcpRedirectUri` — the RFC 8252
 * loopback-aware match from `./redirect-uri.ts`, where the attack it blocks is
 * documented. This is the check that decides where an authorization code is
 * sent; changing it is a security decision, not a refactor.
 */
import { matchesRegisteredMcpRedirectUri } from "./redirect-uri.ts";

/** Next's `searchParams`, before anything has been trusted about it. */
export type SP = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? (v[0] ?? "") : (v ?? ""));

export interface AuthzParams {
  clientId: string;
  redirectUri: string;
  responseType: string;
  scope: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
}

/** Flatten the query string into the seven params the flow uses. Nothing is validated here. */
export function readAuthzParams(sp: SP): AuthzParams {
  return {
    clientId: one(sp.client_id),
    redirectUri: one(sp.redirect_uri),
    responseType: one(sp.response_type),
    scope: one(sp.scope),
    state: one(sp.state),
    codeChallenge: one(sp.code_challenge),
    codeChallengeMethod: one(sp.code_challenge_method),
  };
}

/** The registered client, as much of it as this check reads. */
export interface AuthzClient {
  redirectUris: readonly string[];
}

/**
 * Validate the OAuth request BEFORE trusting the redirect_uri.
 * Returns the message to show the user, or null when the request is acceptable.
 */
export function validateAuthzRequest(p: AuthzParams, client: AuthzClient | null): string | null {
  if (p.responseType !== "code") return "Unsupported response_type (must be 'code').";
  if (!p.clientId) return "Missing client_id.";
  if (!client) return "Unknown client_id — this application is not registered.";
  if (!p.redirectUri || !matchesRegisteredMcpRedirectUri(client.redirectUris, p.redirectUri)) {
    return "The redirect_uri is not registered for this client.";
  }
  if (!p.codeChallenge) return "Missing PKCE code_challenge.";
  if (p.codeChallengeMethod !== "S256") return "code_challenge_method must be S256.";
  return null;
}

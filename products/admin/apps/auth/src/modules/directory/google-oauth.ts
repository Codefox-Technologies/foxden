import {
  GOOGLE_AUTHORIZE_ENDPOINT,
  GOOGLE_TOKEN_ENDPOINT,
  OAuthTokenError,
  authorizeUrl,
  exchangeCode,
  refreshAccessToken,
  type OAuthClient,
  type TokenSet,
} from "@codefox/shared/integrations/oauth.ts";
import { GOOGLE_DIRECTORY_SCOPES } from "@codefox/shared/directory/google.ts";
import { DirectoryReadError } from "@codefox/shared/directory/types.ts";

/**
 * The Google half of connecting a Workspace directory: a Workspace admin
 * consents to the read-only Directory scopes on Admin's own OAuth client, and
 * Admin keeps the refresh token (sealed — see `service.ts`) to mint an access
 * token for each read.
 *
 * This is not sign-in (`@codefox/shared/auth/oidc.ts` asks for `openid email
 * profile` and deliberately never a refresh token); it is a second, separate
 * consent with its own redirect URI, so a declined directory never reads as a
 * failed login.
 */

export interface GoogleDirectoryClient {
  clientId: string;
  clientSecret: string;
  /** `<APP_ORIGIN>/api/directory/google/callback`, byte for byte. */
  redirectUri: string;
}

export function googleDirectoryConsentUrl(client: GoogleDirectoryClient, state: string): string {
  return authorizeUrl({
    endpoint: GOOGLE_AUTHORIZE_ENDPOINT,
    clientId: client.clientId,
    redirectUri: client.redirectUri,
    scopes: GOOGLE_DIRECTORY_SCOPES,
    state,
    extra: {
      // A refresh token is the point: the directory is re-read on "Sync now",
      // long after this access token has expired. `prompt=consent` makes Google
      // issue one again on a reconnect, which it otherwise does only once.
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "false",
    },
  });
}

function oauthClient(client: Omit<GoogleDirectoryClient, "redirectUri"> & { redirectUri?: string }, fetchImpl: typeof fetch): OAuthClient {
  return {
    label: "Google",
    tokenEndpoint: GOOGLE_TOKEN_ENDPOINT,
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    redirectUri: client.redirectUri,
    fetch: fetchImpl,
  };
}

/**
 * Run a token request and turn a refusal into a `DirectoryReadError`. Google's token endpoint puts a code-shaped
 * `error` at the top; the description is free text and stays out of every log line, which is why the shared
 * error's body is not carried over.
 */
async function guarded(what: string, run: () => Promise<TokenSet>): Promise<TokenSet> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof OAuthTokenError) throw new DirectoryReadError(what, err.status, err.code);
    throw err;
  }
}

/** Exchange the consent code. Throws when Google issues no refresh token. */
export async function exchangeGoogleDirectoryCode(
  client: GoogleDirectoryClient,
  code: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ accessToken: string; refreshToken: string }> {
  const tokens = await guarded("google directory code exchange", () => exchangeCode(oauthClient(client, fetchImpl), code));
  if (!tokens.refreshToken) {
    throw new DirectoryReadError("google directory code exchange (no refresh token)", 200, null);
  }
  return { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken };
}

/** A fresh access token from the stored refresh token. */
export async function refreshGoogleAccessToken(
  client: Omit<GoogleDirectoryClient, "redirectUri">,
  refreshToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const tokens = await guarded("google directory token refresh", () => refreshAccessToken(oauthClient(client, fetchImpl), refreshToken));
  return tokens.accessToken;
}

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
 * A second, separate consent on the sign-in client with its own redirect URI: sign-in never asks for a refresh
 * token. Admin keeps this one, sealed (`service.ts`), to read the directory later.
 */

interface GoogleDirectoryClient {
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
      // The directory is read again long after the access token has expired. `prompt=consent` makes Google issue a
      // refresh token again on a reconnect, which it otherwise does only once.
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

/** Google's `error` is code-shaped; the description is free text and stays out of every log line. */
async function guarded(what: string, run: () => Promise<TokenSet>): Promise<TokenSet> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof OAuthTokenError) throw new DirectoryReadError(what, err.status, err.code);
    throw err;
  }
}

/** Throws when Google issues no refresh token. */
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

export async function refreshGoogleAccessToken(
  client: Omit<GoogleDirectoryClient, "redirectUri">,
  refreshToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const tokens = await guarded("google directory token refresh", () => refreshAccessToken(oauthClient(client, fetchImpl), refreshToken));
  return tokens.accessToken;
}

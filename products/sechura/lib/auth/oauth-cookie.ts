import { oauthCookieOptions as options, unpackState } from "@codefox/shared/auth/oauth-state-cookie.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { env } from "@/lib/config/env";

export const OAUTH_COOKIE = "sechura_oauth";
export const oauthCookieOptions = () => options(env().BASE_URL.startsWith("https"));

export type SignInIntent = "signin" | "reauth";

/**
 * `provider` binds the attempt to the callback that may consume it, so a state minted for one provider
 * can't be spent at another. `verifier` is the PKCE secret (unused by Google: "-").
 */
export interface WorkOauthState {
  state: string;
  nonce: string;
  verifier: string;
  provider: string;
  intent: SignInIntent;
  /** The page that asked, for the way back. */
  next: string | null;
}

export const packWorkOauthState = (v: WorkOauthState) => JSON.stringify(v);

export function unpackWorkOauthState(raw: string | undefined): WorkOauthState | null {
  const v = unpackState(raw, ["state", "nonce", "verifier", "provider", "intent"] as const);
  if (!v || (v.intent !== "signin" && v.intent !== "reauth")) return null;
  // Read again, never trusted: the cookie is in the browser.
  return { ...v, intent: v.intent, next: safeReturnPath((JSON.parse(raw!) as { next?: unknown }).next) };
}

export const intentFrom = (url: URL): SignInIntent => (url.searchParams.get("intent") === "reauth" ? "reauth" : "signin");
export const nextFrom = (url: URL): string | null => safeReturnPath(url.searchParams.get("next"));

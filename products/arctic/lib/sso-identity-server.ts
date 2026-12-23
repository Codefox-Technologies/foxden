import "server-only";
import { config } from "./app-config";
import { ssoIdentity, type SsoIdentity } from "./sso-identity";

/**
 * SUPPORT_EMAIL is shown on a page with no sign-in, so an admin who clears it in Settings must actually
 * unpublish it: a stored empty string beats env. Only these two keys are read from settings: the OIDC client
 * id and issuer are env-only in the providers list, and reading them here would relabel a button that had not
 * changed. A separate `server-only` file, so `sso-identity.ts` stays edge-safe.
 */
const SETTINGS_BACKED = ["SUPPORT_EMAIL", "AUTH_SSO_LABEL"] as const;

export function ssoIdentityFromSettings(env: NodeJS.ProcessEnv = process.env): SsoIdentity {
  const resolved: Record<string, string | undefined> = { ...env };
  // undefined for a stored empty string, and spreading it over the env value is what makes clearing the field
  // work.
  for (const key of SETTINGS_BACKED) resolved[key] = config(key, env);
  return ssoIdentity(resolved);
}

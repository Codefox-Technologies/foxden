import "server-only";
import { config } from "./app-config";
import { ssoIdentity, type SsoIdentity } from "./sso-identity";

/**
 * `ssoIdentity` with the settings panel actually connected.
 *
 * `SUPPORT_EMAIL` and `AUTH_SSO_LABEL` are in `CONFIG_FIELDS`, which makes them
 * admin-writable — and a field in that catalogue that nothing reads back is a
 * control that lies. The support address made the lie consequential in the
 * dangerous direction: its help text says the value governs what is published
 * on an unauthenticated page, so an admin CLEARING it has to actually
 * un-publish. Reading env only, a cleared field left the old address on the
 * sign-in screen forever. `resolveConfig` already gives us the right semantics —
 * a stored empty string beats a non-empty env var — so honouring the panel is
 * just a matter of asking it.
 *
 * Only those two keys are overlaid. The OIDC client id and issuer stay
 * env-only even though they are also in the catalogue, because
 * `signInProviders()` and `auth.config.ts` read them from env in the Edge
 * runtime, which has no database: resolving the ISSUER from settings here would
 * relabel a screen whose button had not moved. See the note in
 * `lib/signin-providers.ts` — the panel's OIDC fields seed a box's .env, they
 * do not register a provider in a running process.
 *
 * Separate file, and `server-only`, so `sso-identity.ts` itself stays pure and
 * Edge-safe for the middleware neighbourhood it sits in.
 */
const SETTINGS_BACKED = ["SUPPORT_EMAIL", "AUTH_SSO_LABEL"] as const;

export function ssoIdentityFromSettings(env: NodeJS.ProcessEnv = process.env): SsoIdentity {
  const resolved: Record<string, string | undefined> = { ...env };
  // `config()` returns undefined for a stored empty string, which is precisely
  // "the admin turned this off" — spreading it over the env value is what makes
  // clearing the field work. No DB (DATABASE_URL unset) reads back null and
  // falls through to env, so a demo install is unchanged.
  for (const key of SETTINGS_BACKED) resolved[key] = config(key, env);
  return ssoIdentity(resolved);
}

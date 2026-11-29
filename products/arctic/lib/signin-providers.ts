import { operatorDoorLabel } from "@codefox/shared/auth/sign-in-methods.ts";
import { deploymentMode, signInPolicy } from "./deployment";
import { playgroundOn } from "./playground";

/**
 * Which sign-in buttons to render, matched to the providers `auth.config.ts`
 * actually registers — both read `signInPolicy`, so the two cannot drift: a
 * button for an unregistered provider 404s on /api/auth/signin/<id>, and a
 * registered provider with no button is a box nobody can sign into.
 *
 * The zero-config fallback is the one thing added here: no sign-in at all
 * (no SSO, and no password door either — see `passwordConfigured`) still
 * draws (and registers) Google so Auth.js has a provider and the dormant
 * `pnpm dev` / demo path is unchanged. `authorized` in `auth.config.ts` is
 * what actually gates those boxes, off `signInConfigured()`, not this list.
 *
 * Env-only, like `auth.config.ts` itself. The Settings panel's OIDC fields
 * seed a box's .env; they do not register a provider in a running process.
 *
 * `codefox` is the one button that is not an Auth.js provider: it links to
 * `/api/auth/codefox/start` (`lib/codefox-sso.ts`), and once it is on it
 * replaces the others — see `signInPolicy` for the precedence rule and the
 * `AUTH_LEGACY_PROVIDERS=keep` cutover exception.
 */
export function signInProviders(env: Record<string, string | undefined> = process.env): {
  google: boolean;
  /**
   * Microsoft Entra ID. Not an Auth.js provider: like `codefox`, a link to
   * `/api/auth/microsoft/start` (`lib/microsoft-sso.ts`), whose callback mints
   * the session after the suite's account checks.
   */
  entra: boolean;
  oidc: boolean;
  codefox: boolean;
  /** Built-in email + password (`passwordConfigured`) — a Credentials provider. */
  password: boolean;
} {
  const policy = signInPolicy(env);
  // No zero-config Google on the playground: its one door is Codefox, and a
  // playground without it never booted (lib/playground.ts).
  if (playgroundOn(env)) return policy;
  return policy.google || policy.entra || policy.oidc || policy.codefox || policy.password
    ? policy
    : { google: true, entra: false, oidc: false, codefox: false, password: false };
}

/** The doors a person can be pointed at: the providers minus the password form. */
export type SignInDoors = { google: boolean; entra?: boolean; oidc: boolean; codefox: boolean };

/**
 * Who the Codefox door is named after. Self-hosted, the home org's name. A managed
 * box's accounts are Codefox Cloud's, so it says so: Cloud's verify step and its
 * getting-started page both read "Continue with Codefox" off that box.
 */
export function signInOperator(orgName: string | null | undefined, env: Record<string, string | undefined> = process.env): string | null {
  return deploymentMode(env) === "managed" ? "Codefox" : (orgName ?? null);
}

/**
 * The door a person is told to use, in the words its button carries: what the
 * People panel names when it hands an admin an invitation link. Same answer as
 * the sign-in screen, because it reads the same providers.
 */
export function signInDoorLabel(providers: SignInDoors, operator: string | null): string {
  const doors = [
    providers.codefox && operatorDoorLabel(operator),
    providers.google && "Google",
    providers.entra && "Microsoft",
    providers.oidc && "single sign-on",
  ].filter((door): door is string => Boolean(door));
  return doors.length ? doors.join(" or ") : "Google";
}

/**
 * The sentence above the sign-in buttons: whose account a person is being
 * asked for. The Codefox door alone is the operator's account; beside a direct
 * door (Foxden Cloud's customer-owned Google, or a staged cutover) no single
 * account is the right one to name.
 */
export function signInPrompt(providers: SignInDoors, operator: string | null = null): string {
  const direct = [providers.google, Boolean(providers.entra), providers.oidc].filter(Boolean).length;
  if (providers.codefox && !direct && operator) return `Sign in with your ${operator} account.`;
  if (providers.codefox && !direct) return "Sign in with your organization account.";
  if (providers.codefox || direct > 1) return "Sign in with an approved account.";
  if (providers.google) return "Sign in with an approved Google account.";
  if (providers.entra) return "Sign in with an approved Microsoft account.";
  return "Sign in with your organization account.";
}

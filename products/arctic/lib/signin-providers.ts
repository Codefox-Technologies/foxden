import { operatorDoorLabel } from "@codefox/shared/auth/sign-in-methods.ts";
import { deploymentMode, signInPolicy } from "./deployment";
import { playgroundOn } from "./playground";

/**
 * Reads `signInPolicy`, as `auth.config.ts` does, so a button and its provider cannot drift. With no sign-in
 * at all it still draws Google, because Auth.js needs a provider; `signInConfigured()` is what guards those
 * boxes. `codefox` is a link, not an Auth.js provider.
 */
export function signInProviders(env: Record<string, string | undefined> = process.env): {
  google: boolean;
  /** A link to `/api/auth/microsoft/start`, not an Auth.js provider. */
  entra: boolean;
  oidc: boolean;
  codefox: boolean;
  /** A Credentials provider (`passwordConfigured`). */
  password: boolean;
} {
  const policy = signInPolicy(env);
  // The playground's one door is Codefox.
  if (playgroundOn(env)) return policy;
  return policy.google || policy.entra || policy.oidc || policy.codefox || policy.password
    ? policy
    : { google: true, entra: false, oidc: false, codefox: false, password: false };
}

export type SignInDoors = { google: boolean; entra?: boolean; oidc: boolean; codefox: boolean };

/** Self-hosted, the home org's name. A managed box's accounts are Codefox Cloud's, so it says Codefox. */
export function signInOperator(orgName: string | null | undefined, env: Record<string, string | undefined> = process.env): string | null {
  return deploymentMode(env) === "managed" ? "Codefox" : (orgName ?? null);
}

/** The same words as its button on the sign-in screen. */
export function signInDoorLabel(providers: SignInDoors, operator: string | null): string {
  const doors = [
    providers.codefox && operatorDoorLabel(operator),
    providers.google && "Google",
    providers.entra && "Microsoft",
    providers.oidc && "single sign-on",
  ].filter((door): door is string => Boolean(door));
  return doors.length ? doors.join(" or ") : "Google";
}

/** The Codefox door alone is the operator's account; beside a direct door no single account is right to name. */
export function signInPrompt(providers: SignInDoors, operator: string | null = null): string {
  const direct = [providers.google, Boolean(providers.entra), providers.oidc].filter(Boolean).length;
  if (providers.codefox && !direct && operator) return `Sign in with your ${operator} account.`;
  if (providers.codefox && !direct) return "Sign in with your organization account.";
  if (providers.codefox || direct > 1) return "Sign in with an approved account.";
  if (providers.google) return "Sign in with an approved Google account.";
  if (providers.entra) return "Sign in with an approved Microsoft account.";
  return "Sign in with your organization account.";
}

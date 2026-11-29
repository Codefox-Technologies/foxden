import type { EnforcementMode } from "@codefox/shared/contracts/feed-runtime.ts";
import { enforcementMode } from "@/lib/access/feed";
import { codefoxAuthConfig, type Env } from "@/lib/config/env";

/**
 * Setup's "Sign-in" step: how people get into this instance, read from the server rather than assumed.
 * Passwords with invite links always work (the break-glass door). "Continue with Codefox" is on where
 * CODEFOX_AUTH_ISSUER is set; Codefox Admin's grants decide access only where the access feed is configured, in the
 * ACCESS_ENFORCEMENT mode.
 */
export interface SignInView {
  /** The issuer's origin when the login page offers "Continue with Codefox", else null. */
  codefox: string | null;
  /** What Codefox Admin's grants do here: `off` also wherever the access feed is not configured. */
  access: EnforcementMode;
}

export function signInView(e: Env, facts: { access: EnforcementMode }): SignInView {
  return { codefox: codefoxAuthConfig(e)?.issuer ?? null, access: facts.access };
}

export async function readSignIn(e: Env): Promise<SignInView> {
  return signInView(e, { access: enforcementMode() });
}

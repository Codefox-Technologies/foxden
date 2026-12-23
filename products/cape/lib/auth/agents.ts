import type { ProvisionRefusal } from "@codefox/shared/auth/codefox-callback.ts";

/**
 * A `users` row with `kind = 'agent'` is a non-human principal, not Cape's telephony role of the same name. It is made only by
 * Foxden Admin's signed member invitation, never signs in, and is always the lowest member role.
 */
export const AGENT_CANNOT_SIGN_IN = "agent_cannot_sign_in";

export const AGENT_SIGN_IN_REFUSAL: ProvisionRefusal<typeof AGENT_CANNOT_SIGN_IN> = Object.freeze({ refuse: AGENT_CANNOT_SIGN_IN });

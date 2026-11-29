import type { ProvisionRefusal } from "@codefox/shared/auth/codefox-callback.ts";

/**
 * Agents in Cape (migration 0089). A `users` row with `kind = 'agent'` is a non-human
 * principal made only by Codefox Admin's signed member invitation (`receiveMemberInvitation`). It never signs in, is
 * always the lowest member role (a call-centre agent: not a lead, not an admin), and reaches Cape through the
 * `codefox` suite gateway. "Agent" here is the principal kind, not Cape's telephony role of the same name.
 */
export const AGENT_CANNOT_SIGN_IN = "agent_cannot_sign_in";

/** What an SSO leg's provisioning returns for an agent's address: `/login?error=agent_cannot_sign_in`. */
export const AGENT_SIGN_IN_REFUSAL: ProvisionRefusal<typeof AGENT_CANNOT_SIGN_IN> = Object.freeze({ refuse: AGENT_CANNOT_SIGN_IN });

import type { ProvisionRefusal } from "@codefox/shared/auth/codefox-callback.ts";
import { AppError } from "@/lib/errors";

/**
 * Agents in Culpeo (migration 0032).
 *
 * An agent is a `users` row with `kind = 'agent'`: a non-human principal such as the organisation's service
 * identity, made only by Codefox Admin's signed member invitation (`receiveMemberInvitation`). It never signs in,
 * it is always a `member`, and it reaches Culpeo only through the suite gateway's per-call token (or a personal
 * key an administrator mints for it). What it can then do is its member role's and its inbox grants', nothing more.
 */

/** The refusal every sign-in door gives an agent. Admin's word for it, so a log line reads the same in both. */
export const AGENT_CANNOT_SIGN_IN = "agent_cannot_sign_in";

/** What the Codefox SSO leg's provisioning returns for an agent's address: `/login?error=agent_cannot_sign_in`. */
export const AGENT_SIGN_IN_REFUSAL: ProvisionRefusal<typeof AGENT_CANNOT_SIGN_IN> = Object.freeze({
  refuse: AGENT_CANNOT_SIGN_IN,
});

/** Thrown by the password door and the account-creation door, which have no redirect to carry a reason. */
export class AgentCannotSignInError extends AppError {
  constructor() {
    super(
      AGENT_CANNOT_SIGN_IN,
      403,
      "That address belongs to an agent. An agent never signs in: it works through the suite gateway or a key a manager mints for it.",
    );
  }
}

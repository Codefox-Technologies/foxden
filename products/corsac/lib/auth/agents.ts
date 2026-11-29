import type { ProvisionRefusal } from "@codefox/shared/auth/codefox-callback.ts";
import type { DbOrTx } from "@/lib/db/client";
import { adminEvents } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

/**
 * Agents in Corsac (migration 0033).
 *
 * An agent is a `users` row with `kind = 'agent'`: a non-human principal such
 * as the organisation's service identity, made by Codefox Admin's signed
 * member invitation (`receiveMemberInvitation`) or, for Fennec and Vulpes Library,
 * by the box's link (`lib/api/fennec-link.ts`, `lib/api/library-link.ts`). It never signs in, it is always a member,
 * and it reaches Corsac only through a `csk_` key: one a Corsac admin mints for
 * it (`createAgentApiKey`), or the link's. What that key reaches is
 * `lib/api/auth.ts`'s.
 */

/** The refusal every sign-in door gives an agent. Admin's word for it, so a log line reads the same in both. */
export const AGENT_CANNOT_SIGN_IN = "agent_cannot_sign_in";

/** What an SSO leg's provisioning returns for an agent's address: `/login?error=agent_cannot_sign_in`. */
export const AGENT_SIGN_IN_REFUSAL: ProvisionRefusal<typeof AGENT_CANNOT_SIGN_IN> = Object.freeze({
  refuse: AGENT_CANNOT_SIGN_IN,
});

/** Thrown by the invitation and reset doors, which have no redirect to carry a reason. */
export class AgentCannotSignInError extends Error {
  readonly code = AGENT_CANNOT_SIGN_IN;
  constructor() {
    super("That address belongs to an agent. An agent never signs in: it works through an API key a manager mints for it.");
  }
}

/** One line in `admin_events`. `actorUserId` null is Codefox Admin, or the box when `detail.via` says so. */
export async function recordAdminEvent(
  db: DbOrTx,
  event: { actorUserId: string | null; action: string; subjectId: string; detail?: Record<string, unknown> },
): Promise<void> {
  await db.insert(adminEvents).values({
    id: newId("aev"),
    actorUserId: event.actorUserId,
    action: event.action,
    subjectId: event.subjectId,
    detail: event.detail ?? {},
  });
}

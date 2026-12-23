import type { ProvisionRefusal } from "@codefox/shared/auth/codefox-callback.ts";
import type { DbOrTx } from "@/lib/db/client";
import { adminEvents } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

/**
 * An agent is a `users` row with `kind = 'agent'`. It never signs in, it is always a member, and it reaches
 * Corsac only through a `csk_` key: one an admin mints for it (`createAgentApiKey`), or a box link's.
 */

/** Admin's word for it, so a log line reads the same in both. */
export const AGENT_CANNOT_SIGN_IN = "agent_cannot_sign_in";

export const AGENT_SIGN_IN_REFUSAL: ProvisionRefusal<typeof AGENT_CANNOT_SIGN_IN> = Object.freeze({
  refuse: AGENT_CANNOT_SIGN_IN,
});

/** For the invitation and reset doors, which have no redirect to carry a reason. */
export class AgentCannotSignInError extends Error {
  readonly code = AGENT_CANNOT_SIGN_IN;
  constructor() {
    super("That address belongs to an agent. An agent never signs in: it works through an API key a manager mints for it.");
  }
}

/** `actorUserId` null is Codefox Admin, or the box when `detail.via` says so. */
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

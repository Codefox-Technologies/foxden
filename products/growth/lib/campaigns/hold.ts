import type { Refused } from "@/lib/access/manage";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { CAMPAIGN_REFUSE, HOLD_REFUSE } from "./words";

/**
 * Who may let mail go: a person who can manage Growth, on a screen, always; a tool call, an agent's or a manager's,
 * only while the hold is off (while it is on, a send or schedule asks instead and a pick is refused); anyone else,
 * never. Pausing and cancelling are never held.
 */
export { holdOn as agentHoldOn, setAgentHold, type Via } from "@/lib/outward/hold";

export async function sendRight(dbx: DbOrTx, by: User, via: Via): Promise<"release" | "ask" | Refused> {
  if (by.kind !== "agent" && !canManage(by)) return { error: CAMPAIGN_REFUSE.send };
  return (await mustAsk(dbx, by, via)) ? "ask" : "release";
}

/** Whether `by` may pick the subject the rest of a test's audience gets: a release of the remainder. Null when they may. */
export async function mayPick(dbx: DbOrTx, by: User, via: Via): Promise<string | null> {
  if (by.kind !== "agent" && !canManage(by)) return CAMPAIGN_REFUSE.pick;
  return (await mustAsk(dbx, by, via)) ? HOLD_REFUSE.pick : null;
}

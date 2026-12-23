import { eq } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import { HOLD_REFUSE } from "./words";

export { HOLD_COPY, HOLD_REFUSE } from "./words";

/**
 * The hold, for everything that goes out of the company and cannot be called back: one workspace setting
 * (`agent_send_hold`). While it is on, whatever an agent or any tool call asks for (a manager's assistant's included,
 * since the gateway may confirm a call for its caller) waits for a person's click on the thing's own page. Every
 * outward kind asks `mustAsk`.
 * Stopping is never held: pausing, cancelling, taking a page down or a link off is open to whoever may do it. Going
 * out again after a stop is a person's while the hold is on.
 */

export type Via = "screen" | "tool";

export async function holdOn(dbx: DbOrTx): Promise<boolean> {
  const [row] = await dbx.select({ on: instanceSettings.agentSendHold }).from(instanceSettings).where(eq(instanceSettings.id, "default")).limit(1);
  return row?.on ?? true;
}

/** A live journey holds whoever such a change brings in while the hold is on (`lib/journeys/enter.ts`). */
export const madeByTool = (by: Pick<User, "kind">, via: Via): boolean => by.kind === "agent" || via === "tool";

/** True when asked by an agent, or through any tool, while the hold is on. */
export async function mustAsk(dbx: DbOrTx, by: User, via: Via): Promise<boolean> {
  if (by.kind !== "agent" && via !== "tool") return false;
  return holdOn(dbx);
}

/**
 * Turn the hold on or off, for a person who can manage Growth. Off only on the screen: a tool that could switch it
 * off could send past it on the next call.
 */
export async function setAgentHold(db: Db, by: User, raw: unknown, via: Via): Promise<Refused | { on: boolean; changed: boolean }> {
  if (by.kind === "agent" || !canManage(by)) return { error: HOLD_REFUSE.manage };
  const on = typeof raw === "boolean" ? raw : raw === "on" || raw === "true" ? true : raw === "off" || raw === "false" || raw === "" ? false : null;
  if (on === null) return { error: "Say on or off." };
  if (!on && via === "tool") return { error: HOLD_REFUSE.offByTool };
  return db.transaction(async (tx) => {
    const was = await holdOn(tx);
    if (was === on) return { on, changed: false };
    await tx.update(instanceSettings).set({ agentSendHold: on, updatedAt: new Date() }).where(eq(instanceSettings.id, "default"));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "agents.hold_changed", targetType: "settings", meta: { on } });
    return { on, changed: true };
  });
}

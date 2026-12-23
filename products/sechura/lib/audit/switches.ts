import type { Actor } from "@/lib/access/actor";
import type { Tx } from "@/lib/db/tx";
import { recordSecurityEvent } from "./security";

/** Called in the switch's own transaction, after its write. */

/**
 * Recorded also when AI is switched on again to a different destination: data then goes elsewhere. A save
 * that changes neither writes nothing.
 */
export async function recordAiSwitch(
  tx: Tx, actor: Actor,
  was: { enabled: boolean; destination: "gateway" | "direct" | null },
  now: { enabled: boolean; destination: "gateway" | "direct" | null },
): Promise<void> {
  if (now.enabled && (!was.enabled || was.destination !== now.destination))
    await recordSecurityEvent(tx, { kind: "ai.enabled", actor, detail: { destination: now.destination } });
  else if (!now.enabled && was.enabled)
    await recordSecurityEvent(tx, { kind: "ai.disabled", actor, detail: { destination: was.destination } });
}

/** On a real change only, with the sessions a switch-off ended. */
export async function recordPortalSwitch(tx: Tx, actor: Actor, change: { was: boolean; enabled: boolean; endedSessions?: number }): Promise<void> {
  if (change.was === change.enabled) return;
  await recordSecurityEvent(tx, {
    kind: change.enabled ? "portal.enabled" : "portal.disabled", actor,
    detail: change.enabled ? {} : { endedSessions: change.endedSessions ?? 0 },
  });
}

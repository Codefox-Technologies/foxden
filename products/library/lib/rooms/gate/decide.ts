/**
 * Whether a room's gated items open for this invitee. It fails closed: no steps, a step not done, a kind
 * this build does not know, or a source not set up, unreachable or too slow all keep them shut. Nothing
 * else decides a gated item: lib/rooms/deliver.ts asks `decide` before serving one, every time.
 */
import type { DbOrTx } from "@/lib/db/client";
import { gateView, itemDecision, type GateDecision, type ViewOptions } from "./engine";

export type { GateDecision } from "./engine";

export interface GateQuestion {
  room: Parameters<typeof gateView>[1];
  invitee: { id: string; email: string };
  /** The item, and the step it opens after (absent or null: every live step). */
  item: { id: string; opensAfterStepId?: string | null };
}

export async function decide(db: DbOrTx, q: GateQuestion, opts: Omit<ViewOptions, "reconcile"> = {}): Promise<GateDecision> {
  return itemDecision(await gateView(db, q.room, q.invitee.id, { ...opts, reconcile: true }), q.item);
}

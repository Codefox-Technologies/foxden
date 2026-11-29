/**
 * The gate (design §11.4): whether a room's gated items open for this invitee. A room's gate
 * is an ordered list of steps its owner chooses (founder), each a kind in./steps, and its state is
 * derived, never set by hand (./engine.ts).
 *
 * It **fails closed**: a room with no steps keeps its gated items shut, and so does any step not done, a
 * kind this build does not know, or a source not set up, unreachable or slower than the budget. Before it
 * answers, any gap in a source's confirmations is closed by asking the source (./reconcile.ts). Nothing
 * else in Library decides a gated item: lib/rooms/deliver.ts asks `decide` before serving one, every time,
 * and serves the open cut only on `{ open: true }`. Each item counts only the steps up to its own
 * (`itemDecision`, 0044); one naming none, or a step since removed, counts every live step.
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

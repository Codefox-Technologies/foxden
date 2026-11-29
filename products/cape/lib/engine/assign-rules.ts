/**
 * Plan 04 Phase 1: the pure rules of queue control — no database, so the console, the lead's page and the unit tests
 * share them with the engine.
 */

/** Priority has three steps on `02`'s 0–100 scale. */
export const PRIORITIES = [{ value: 0, label: "Normal" }, { value: 50, label: "High" }, { value: 100, label: "Urgent" }] as const;
export type Priority = typeof PRIORITIES[number]["value"];
export const isPriority = (value: unknown): value is Priority => PRIORITIES.some(p => p.value === value);
export const priorityLabel = (value: number) => PRIORITIES.find(p => p.value === value)?.label ?? `Priority ${value}`;

/** A directed offer lapses this long after it was made when the target's console never received it… */
export const ASSIGN_UNDELIVERED_SECONDS = 10;
/** …and this long after its console received it. */
export const ASSIGN_DELIVERED_SECONDS = 15;

/** When an open assignment lapses: 10 s after it was made if never delivered, 15 s after delivery otherwise. */
export function assignmentDeadline(createdAt: Date, deliveredAt: Date | null): Date {
  return deliveredAt ? new Date(deliveredAt.getTime() + ASSIGN_DELIVERED_SECONDS * 1000)
    : new Date(createdAt.getTime() + ASSIGN_UNDELIVERED_SECONDS * 1000);
}

/**
 * MS-2 / MS-3, as Phase 1 needs them: what a directed offer's end says about the agent.
 *  - family 8 — delivered to the target's console and not taken before it lapsed: a genuine miss;
 *  - family 7 — it lapsed without ever reaching the console: the console's or the network's failing, never a miss;
 *  - a decline, a cancellation (the caller left the queue, the lead moved it, the session ended) or an accept is not
 *    a lapse at all.
 * Only a lead's `assign` and a direct transfer count (MS-6: a broadcast offer never does); a `pull` is the lead's own
 * act and never counts against them.
 */
export type DirectedKind = "assign" | "pull" | "transfer";
export type DirectedEnd = "lapsed" | "declined" | "cancelled" | "accepted";
export function classifyMiss(offer: { kind: DirectedKind; end: DirectedEnd; delivered: boolean }): { family: 7 | 8 | null; miss: boolean } {
  if (offer.end !== "lapsed") return { family: null, miss: false };
  const family = offer.delivered ? 8 : 7;
  return { family, miss: family === 8 && offer.kind !== "pull" };
}

/** The order callers are offered in: priority first (highest), then the age the visit keeps (oldest first). */
export function offerOrder(a: { priority: number; orderingAt: Date | string }, b: { priority: number; orderingAt: Date | string }): number {
  return b.priority - a.priority || new Date(a.orderingAt).getTime() - new Date(b.orderingAt).getTime();
}

/** No database here: the console, the lead's page and the unit tests share these rules with the engine. */

export const PRIORITIES = [{ value: 0, label: "Normal" }, { value: 50, label: "High" }, { value: 100, label: "Urgent" }] as const;
export type Priority = typeof PRIORITIES[number]["value"];
export const isPriority = (value: unknown): value is Priority => PRIORITIES.some(p => p.value === value);
export const priorityLabel = (value: number) => PRIORITIES.find(p => p.value === value)?.label ?? `Priority ${value}`;

export const ASSIGN_UNDELIVERED_SECONDS = 10;
export const ASSIGN_DELIVERED_SECONDS = 15;

export function assignmentDeadline(createdAt: Date, deliveredAt: Date | null): Date {
  return deliveredAt ? new Date(deliveredAt.getTime() + ASSIGN_DELIVERED_SECONDS * 1000)
    : new Date(createdAt.getTime() + ASSIGN_UNDELIVERED_SECONDS * 1000);
}

/**
 * Family 8: delivered to the target's console and not taken before it lapsed, a genuine miss. Family 7: it never
 * reached the console, so never a miss. A decline, a cancellation or an accept is not a lapse. Only a lead's `assign`
 * and a direct transfer count; a `pull` is the lead's own act.
 */
export type DirectedKind = "assign" | "pull" | "transfer";
export type DirectedEnd = "lapsed" | "declined" | "cancelled" | "accepted";
export function classifyMiss(offer: { kind: DirectedKind; end: DirectedEnd; delivered: boolean }): { family: 7 | 8 | null; miss: boolean } {
  if (offer.end !== "lapsed") return { family: null, miss: false };
  const family = offer.delivered ? 8 : 7;
  return { family, miss: family === 8 && offer.kind !== "pull" };
}

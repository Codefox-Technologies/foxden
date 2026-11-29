/**
 * Phase 4's counters: Ask, the suite graph's calls and room references, counted in the
 * app's process since it started and served with the rest of what is measured on `/api/ops/metrics` (./metrics.ts).
 * Named here once, by phase 4's groundwork, so the streams that count them (Ask, the suite client, rooms by
 * reference) only call `count`. Counts only: never a question, an answer, a record's title or a person.
 */
export const COUNTERS = [
  // Ask (WS8): an answer given, "nothing you can open answers this", refused by a limit (Admin's or the per-minute
  // one), the gateway not reachable, and a page left out because it holds a flagged credential.
  "ask.answered",
  "ask.nothing",
  "ask.limited",
  "ask.unavailable",
  "ask.flagged_left_out",
  // The suite graph (WS6): tokens minted and refused by Admin, calls to a product, and those that came back with no
  // usable answer (a timeout, a product down, an answer that did not parse) or a refusal.
  "suite.minted",
  "suite.mint_refused",
  "suite.calls",
  "suite.unanswered",
  "suite.refused",
  // Rooms by reference (WS9): views asked of the source, allowed, denied, refused because the bytes no longer hash
  // to the pinned SHA-256, and unanswered.
  "room_reference.views",
  "room_reference.allowed",
  "room_reference.denied",
  "room_reference.changed",
  "room_reference.unanswered",
] as const;

export type Counter = (typeof COUNTERS)[number];

const counts = new Map<Counter, number>();

export function count(name: Counter, by = 1): void {
  counts.set(name, (counts.get(name) ?? 0) + by);
}

/** Every counter, zero for one never counted. */
export function readCounters(): Record<Counter, number> {
  return Object.fromEntries(COUNTERS.map((c) => [c, counts.get(c) ?? 0])) as Record<Counter, number>;
}

/** For tests: start counting again. */
export function resetCounters(): void {
  counts.clear();
}

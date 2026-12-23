/** Counts only: never a question, an answer, a record's title or a person. */
const COUNTERS = [
  // Ask: an answer given, "nothing you can open answers this", refused by a limit (Admin's or the per-minute
  // one), the gateway not reachable, and a page left out because it holds a flagged credential.
  "ask.answered",
  "ask.nothing",
  "ask.limited",
  "ask.unavailable",
  "ask.flagged_left_out",
  // The suite graph: tokens minted and refused by Admin, calls to a product, and those that came back with no
  // usable answer (a timeout, a product down, an answer that did not parse) or a refusal.
  "suite.minted",
  "suite.mint_refused",
  "suite.calls",
  "suite.unanswered",
  "suite.refused",
  // Rooms by reference: views asked of the source, allowed, denied, refused because the bytes no longer hash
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

export function readCounters(): Record<Counter, number> {
  return Object.fromEntries(COUNTERS.map((c) => [c, counts.get(c) ?? 0])) as Record<Counter, number>;
}

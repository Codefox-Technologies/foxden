import { builtinFor, callOutcomeSetOf } from "@/lib/campaigns/builtin";
import type { CallOutcomeSet, OutcomeFlags } from "@/lib/campaigns/types";
import type { Booking } from "./booking";

/**
 * Stage 8b-2 (plan 03 P7): the wrap-up's keys come from the call's own outcome set — `GET /api/agent/outcome-set`, the version
 * the call was dialled under (a campaign's set, else the built-in for its direction). Until that read answers, and if it
 * fails, the console uses the built-in set for the call's direction from code; it is value for value what the server gives
 * for a call with no campaign, so an agent on the built-ins sees nothing change.
 *
 * A key: an outcome's own hotkey; else its position (1–9) when no outcome claimed that key as its own; else none (it is
 * clicked). A set of more than one group captions each group over its first key.
 */
export type CallDirection = "inbound" | "outbound";
export interface WrapupKey {
  code: string;
  label: string;
  /** The key that picks it ("1"…"9", "a"…"z"), or null: no key, it is clicked. */
  key: string | null;
  /** Its group's code; `caption` is the group's label on the group's first key when the set has more than one group. */
  group: string;
  caption: string | null;
  flags: OutcomeFlags;
}

/** The built-in set for a call's direction, as the server would give it. */
export function builtinCallSet(direction: CallDirection): CallOutcomeSet {
  return callOutcomeSetOf(builtinFor(direction));
}

/**
 * 8b-2 review I1: the set a wrap-up may offer. An outbound call's is only ever its own, as read — a campaign's copy of the
 * built-in keeps its codes and may change what they mean, so a guess could save an outcome under a meaning the agent never
 * saw. Until it is read: none ("Loading outcomes…"). An inbound call only ever uses the built-in inbound set.
 */
export function shownSet(direction: CallDirection | undefined, read: CallOutcomeSet | undefined): CallOutcomeSet | null {
  return read ?? (direction === "outbound" ? null : builtinCallSet("inbound"));
}

export function wrapupKeys(set: CallOutcomeSet | null): WrapupKey[] {
  if (!set) return [];
  const own = new Set(set.groups.flatMap(g => g.outcomes.map(o => o.hotkey).filter((k): k is string => !!k)));
  const captions = set.groups.length > 1;
  let position = 0;
  return set.groups.flatMap(g => g.outcomes.map((o, i) => {
    position++;
    const byPosition = position <= 9 && !own.has(String(position)) ? String(position) : null;
    return { code: o.code, label: o.label, key: o.hotkey ?? byPosition, group: g.code, caption: captions && i === 0 ? g.label : null, flags: o.flags };
  }));
}

/** The footer's word for the wrap-up's keys: "1–7" / "1–5" on the built-ins (any run from 1), else the keys themselves. */
export function keysWords(keys: readonly WrapupKey[]): string {
  const ks = keys.map(k => k.key).filter((k): k is string => !!k);
  if (ks.length > 1 && ks.every((k, i) => k === String(i + 1))) return `1–${ks.length}`;
  return ks.length > 6 ? `${ks.slice(0, 6).join(" ")} …` : ks.join(" ");
}

/** The outcome a pressed key picks, or null. */
export function keyFor(keys: readonly WrapupKey[], pressed: string): WrapupKey | null {
  const k = pressed.toLowerCase();
  return keys.find(x => x.key === k) ?? null;
}

/** An outcome of this set, or null (a draft from another set, an AI hint outside it). */
export function outcomeIn(set: CallOutcomeSet | null, code: string): WrapupKey | null {
  return wrapupKeys(set).find(k => k.code === code) ?? null;
}

/** "Mark the … done" starts ticked when a person answered (the built-in's Connected outcomes), until the agent sets it. */
export function markDoneByDefault(key: WrapupKey): boolean {
  return key.flags.humanAnswered;
}

/** Whether this outcome books a callback: an outbound callback outcome always ("Call back later"); an inbound one (Follow up)
 * when she ticks "Schedule a call back". */
export function bookingAsked(set: CallOutcomeSet | null, code: string, booking: Booking | undefined): boolean {
  const o = outcomeIn(set, code);
  if (!set || !o?.flags.callback) return false;
  return set.direction === "outbound" || !!booking?.on;
}

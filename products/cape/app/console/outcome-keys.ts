import { builtinFor, callOutcomeSetOf } from "@/lib/campaigns/builtin";
import type { CallOutcomeSet, OutcomeFlags } from "@/lib/campaigns/types";
import type { Booking } from "./booking";

export type CallDirection = "inbound" | "outbound";
export interface WrapupKey {
  code: string;
  label: string;
  /** The key that picks it ("1"…"9", "a"…"z"), or null: no key, it is clicked. */
  key: string | null;
  group: string;
  caption: string | null;
  flags: OutcomeFlags;
}

function builtinCallSet(direction: CallDirection): CallOutcomeSet {
  return callOutcomeSetOf(builtinFor(direction));
}

/**
 * An outbound call's set is only ever its own, as read: a campaign's copy keeps the built-in codes and may change what they mean,
 * so a guess could save an outcome under a meaning the agent never saw. Until it is read: none.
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

/** The outcome a pressed key picks, or null. */
export function keyFor(keys: readonly WrapupKey[], pressed: string): WrapupKey | null {
  const k = pressed.toLowerCase();
  return keys.find(x => x.key === k) ?? null;
}

/** An outcome of this set, or null (a draft from another set, an AI hint outside it). */
export function outcomeIn(set: CallOutcomeSet | null, code: string): WrapupKey | null {
  return wrapupKeys(set).find(k => k.code === code) ?? null;
}

export function markDoneByDefault(key: WrapupKey): boolean {
  return key.flags.humanAnswered;
}

export function skipLoses(set: CallOutcomeSet | null, draft: { outcome: string; note: string; optOut?: boolean; booking?: Booking }): boolean {
  return draft.note.trim() !== "" || !!draft.optOut || bookingAsked(set, draft.outcome, draft.booking) || !!outcomeIn(set, draft.outcome)?.flags.optOut;
}

export function bookingAsked(set: CallOutcomeSet | null, code: string, booking: Booking | undefined): boolean {
  const o = outcomeIn(set, code);
  if (!set || !o?.flags.callback) return false;
  return set.direction === "outbound" || !!booking?.on;
}

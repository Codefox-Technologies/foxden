import { INBOUND_OUTCOMES, OUTBOUND_OUTCOMES, OUTCOME_LABELS, OUTCOME_SET_NAMES, outcomeGroup, type Outcome, type OutboundOutcome } from "@/lib/outbound/outcomes";
import type { BuiltinOutcomeSet, CallOutcomeSet, OutcomeDef, OutcomeDirection, OutcomeFlags, OutcomeGroupDef, OutcomeSetDefinition } from "./types";

/**
 * Plan 03 P7: the two outcome sets Cape shipped fixed in code (`lib/outbound/outcomes.ts`: plan 03 P2's outbound set and
 * the provisional inbound one), as the configurable model's two **built-in** sets — value for value, so no call, report,
 * wrap-up or AI prompt reads differently after the move. SQL 0053 seeds exactly these rows (the integration suite checks
 * the two are equal); they are never edited. Client-safe.
 *
 * Their flags carry what code decided before: "Do not call" opts out (it writes the do-not-call list — Bastian's mapping,
 * now data); "Call back later" and "Follow up" open the callback picker. The descriptions are what the AI summary has
 * always told the model each outcome means (7c), so its prompt for a built-in set is byte for byte what it was.
 */
export interface OutcomeSetRecord {
  id: string;
  key: BuiltinOutcomeSet | null;
  name: string;
  direction: OutcomeDirection;
  version: number;
  /** The set's name in the log (`wrapup.recorded.outcomeSet`, `call_analyses.outcome_set`): a built-in's key, as always;
   * an admin's set by id and version, so a log line can always find the definition it was written under. */
  logName: string;
  definition: OutcomeSetDefinition;
}

const MEANINGS: Record<Outcome, string> = {
  resolved: "the customer's need was met on this call",
  follow_up: "someone has to act after the call (a promised call back, a check, a fix)",
  wrong_number: "the customer reached the wrong place or person",
  not_interested: "the customer declined what was offered",
  other: "the call does not fit the other outcomes",
  interested: "the person called wants to go further (a meeting, a quote, more information)",
  call_back_later: "the person asked to be called again at another time",
  do_not_call: "the person asked not to be called again",
  left_voicemail: "a voicemail or answering machine answered and the agent left a message",
  machine_no_message: "a voicemail or answering machine answered and no message was left",
};
const NO: OutcomeFlags = { humanAnswered: false, contact: false, success: false, optOut: false, terminal: false, callback: false, machine: false };
const OUTBOUND_FLAGS: Record<OutboundOutcome, Partial<OutcomeFlags>> = {
  interested: { humanAnswered: true, contact: true },
  not_interested: { humanAnswered: true, contact: true, terminal: true },
  call_back_later: { humanAnswered: true, contact: true, callback: true },
  wrong_number: { humanAnswered: true, terminal: true },
  do_not_call: { humanAnswered: true, contact: true, optOut: true, terminal: true },
  left_voicemail: { machine: true },
  machine_no_message: { machine: true },
};
const INBOUND_FLAGS: Record<typeof INBOUND_OUTCOMES[number], Partial<OutcomeFlags>> = {
  resolved: { humanAnswered: true, contact: true, success: true },
  follow_up: { humanAnswered: true, contact: true, callback: true },
  wrong_number: { humanAnswered: true },
  not_interested: { humanAnswered: true, contact: true },
  other: { humanAnswered: true, contact: true },
};
const def = (code: Outcome, index: number, category: string, flags: Partial<OutcomeFlags>): OutcomeDef =>
  ({ code, label: OUTCOME_LABELS[code], description: MEANINGS[code], category, hotkey: String(index + 1), flags: { ...NO, ...flags } });

export const BUILTIN_OUTBOUND: OutcomeSetRecord = {
  id: "ocs_builtinOutbound1", key: "outbound-p2", name: "Outbound (built-in)", direction: "outbound", version: 1, logName: OUTCOME_SET_NAMES.outbound,
  definition: { groups: (["connected", "no-contact"] as const).map(code => ({ code, label: code === "connected" ? "Connected" : "No contact",
    outcomes: OUTBOUND_OUTCOMES.map((o, i) => ({ o, i })).filter(({ o }) => outcomeGroup(o) === code).map(({ o, i }) => def(o, i, code, OUTBOUND_FLAGS[o])) })) },
};
export const BUILTIN_INBOUND: OutcomeSetRecord = {
  id: "ocs_builtinInbound01", key: "provisional-m1", name: "Inbound (built-in, provisional)", direction: "inbound", version: 1, logName: OUTCOME_SET_NAMES.inbound,
  definition: { groups: [{ code: "inbound", label: "Outcome", outcomes: INBOUND_OUTCOMES.map((o, i) => def(o, i, "inbound", INBOUND_FLAGS[o])) }] },
};
export const BUILTIN_SETS: readonly OutcomeSetRecord[] = [BUILTIN_OUTBOUND, BUILTIN_INBOUND];

/** The set a call with no campaign takes: the built-in for its direction. */
export function builtinFor(direction: OutcomeDirection): OutcomeSetRecord {
  return direction === "outbound" ? BUILTIN_OUTBOUND : BUILTIN_INBOUND;
}
/** A built-in by its log name (`wrapup.recorded.outcomeSet`), for history written before 0053. */
export function builtinByLogName(name: string): OutcomeSetRecord | null {
  return BUILTIN_SETS.find(s => s.logName === name) ?? null;
}
/** An outcome of a set, with its group — or null when the set has no such code. */
export function findOutcome(definition: OutcomeSetDefinition, code: string): { group: OutcomeGroupDef; def: OutcomeDef } | null {
  for (const group of definition.groups) for (const d of group.outcomes) if (d.code === code) return { group, def: d };
  return null;
}
export function outcomeCodes(definition: OutcomeSetDefinition): string[] {
  return definition.groups.flatMap(g => g.outcomes.map(o => o.code));
}
/** The log name of an admin's set at a version. */
export const customLogName = (id: string, version: number) => `${id}@v${version}`;
/** What a wrap-up screen is given (`GET /api/agent/outcome-set`). */
export function callOutcomeSetOf(s: OutcomeSetRecord): CallOutcomeSet {
  return { id: s.id, version: s.version, name: s.name, builtin: s.key, direction: s.direction,
    groups: s.definition.groups.map(g => ({ code: g.code, label: g.label, outcomes: g.outcomes.map(o => ({ code: o.code, label: o.label, description: o.description,
      hotkey: o.hotkey, flags: { ...o.flags } })) })) };
}

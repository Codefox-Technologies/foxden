import { addDays, localDateOf, localMidnight } from "@/lib/reports/zone";
import { ABANDON_LOCKOUT_HOURS, RETRY_LIMITS, type CampaignCaps, type LeadCloseReason, type LeadHeldReason, type NumberKind, type OutcomeFlags,
  type OutcomeSetDefinition, type RetryRule, type SystemOutcome } from "./types";

/**
 * Plan 03 P7: the retry engine (`01` §1.6) — when a campaign lead is called again, decided once, when an attempt ends:
 * at its final status for a call nobody answered, at the wrap-up for one somebody did. Pure: the engine reads the facts
 * (`lib/campaigns/verdict.ts`) and writes what this decides onto the lead. Table and property tests beside it.
 *
 * In order — the first that applies decides:
 *  1. a never-executed attempt changes nothing (`06` ES-25: it is not an attempt);
 *  2. an unknown placement holds the lead for a person (CB-24: never retried by itself — the first call may be ringing);
 *     an answered call with no wrap-up yet holds it until the wrap-up;
 *  3. an opt-out outcome closes it (`opted-out`), a terminal one closes it (`terminal`), a callback outcome with a booking
 *     closes it (`callback`: the callback owns the next call) — whatever the rules say;
 *  4. the lifetime cap reached closes it (`exhausted`);
 *  5. `invalid-number` retires that number and plans the lead's next active number after the minimum delay (`no-numbers`
 *     when none is left);
 *  6. the first rule that matches (outcome, and number kind when it says one) — none: closes it (`no-rule`); its cap
 *     reached (this attempt included): closes it (`exhausted`); else its Nth delay for the Nth match (the last repeats),
 *     from the call's end;
 *  7. `agent-lost` (answered, nobody there): never sooner than 72 hours (`01` §1.4 item 5);
 *  8. moved past every cap: the callee's local day (`daily`) and any 24 hours (`rolling24h`), counting every call the client
 *     made to the lead's numbers (`capsFreeAt`) — so a planned time never lands where the admission would refuse it;
 *  9. the number: the next active one after the dialled one (wrapping) when the rule advances; else the same one while it
 *     is active, else the next active one; none: closes it (`no-numbers`).
 *
 * The admission checks the caps and the lead's next-eligible time again at the dial, at the join and at the fence: a plan
 * is never authority to dial.
 */
export type AttemptStatus =
  | { kind: "system"; code: SystemOutcome }
  | { kind: "agent"; code: string; flags: OutcomeFlags; callbackBooked: boolean }
  | { kind: "unresolved" } | { kind: "awaiting-disposition" } | { kind: "never-executed" };

export interface RetryNumber { id: string; position: number; active: boolean; kind: NumberKind }
/** One of the lead's earlier counted attempts on this campaign (not the one that just ended): what it ended as (its
 * disposition, else its system result, else `unresolved`) and the kind of number it went to. */
export interface PriorAttempt { status: string; numberKind: NumberKind }
export interface RetryInput {
  rules: readonly RetryRule[];
  caps: CampaignCaps;
  /** The dialled number's IANA zone: the callee's local day. */
  zone: string;
  /** When the attempt ended: the delay runs from here. */
  endedAt: Date;
  /** The number it went to. */
  numberId: string;
  status: AttemptStatus;
  prior: readonly PriorAttempt[];
  /** When every counted call this client made to the lead's numbers was dialled (any source) — this one included. */
  personDials: readonly Date[];
  /** The lead's numbers as they are now. */
  numbers: readonly RetryNumber[];
}
export type RetryWhy = "rule-delay" | "abandon-lockout" | "daily-cap" | "rolling-cap" | "invalid-number";
export type RetryVerdict =
  | { kind: "retry"; at: Date; numberId: string; rule: number | null; matched: number; why: RetryWhy[]; retire?: string }
  | { kind: "close"; reason: LeadCloseReason; retire?: string }
  | { kind: "held"; reason: LeadHeldReason }
  | { kind: "unchanged" };

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

export function decideRetry(input: RetryInput): RetryVerdict {
  const { status } = input;
  if (status.kind === "never-executed") return { kind: "unchanged" };
  if (status.kind === "unresolved") return { kind: "held", reason: "unresolved" };
  if (status.kind === "awaiting-disposition") return { kind: "held", reason: "awaiting-disposition" };
  if (status.kind === "agent") {
    if (status.flags.optOut) return { kind: "close", reason: "opted-out" };
    if (status.flags.terminal) return { kind: "close", reason: "terminal" };
    if (status.flags.callback && status.callbackBooked) return { kind: "close", reason: "callback" };
  }
  const retire = status.kind === "system" && status.code === "invalid-number" ? input.numberId : undefined;
  const withRetired = <T extends RetryVerdict>(v: T): T => (retire ? { ...v, retire } : v);
  if (input.prior.length + 1 >= input.caps.lifetime) return withRetired({ kind: "close", reason: "exhausted" });
  const ended = input.endedAt.getTime();
  const numbers = input.numbers.map(n => (n.id === retire ? { ...n, active: false } : n)).sort((a, b) => a.position - b.position);
  if (retire) {
    const next = nextActive(numbers, input.numberId, true);
    if (!next) return { kind: "close", reason: "no-numbers", retire };
    const planned = withCaps(input, ended + RETRY_LIMITS.minDelayMinutes * MINUTE, ["invalid-number"]);
    return { kind: "retry", at: planned.at, numberId: next.id, rule: null, matched: 1, why: planned.why, retire };
  }
  const code = status.code;
  const kind = input.numbers.find(n => n.id === input.numberId)?.kind ?? "unknown";
  const ruleIndex = input.rules.findIndex(r => matches(r, code, kind));
  if (ruleIndex < 0) return { kind: "close", reason: "no-rule" };
  const rule = input.rules[ruleIndex];
  const matched = 1 + input.prior.filter(p => matches(rule, p.status, p.numberKind)).length;
  if (matched >= rule.cap) return { kind: "close", reason: "exhausted" };
  const delay = Math.max(RETRY_LIMITS.minDelayMinutes, rule.delaysMinutes[Math.min(matched, rule.delaysMinutes.length) - 1] ?? RETRY_LIMITS.minDelayMinutes);
  let at = ended + delay * MINUTE;
  const why: RetryWhy[] = ["rule-delay"];
  if (status.kind === "system" && status.code === "agent-lost" && at < ended + ABANDON_LOCKOUT_HOURS * HOUR) {
    at = ended + ABANDON_LOCKOUT_HOURS * HOUR;
    why.push("abandon-lockout");
  }
  const next = rule.advance ? nextActive(numbers, input.numberId, true) : (numbers.find(n => n.id === input.numberId && n.active) ?? nextActive(numbers, input.numberId, true));
  if (!next) return { kind: "close", reason: "no-numbers" };
  const planned = withCaps(input, at, why);
  return { kind: "retry", at: planned.at, numberId: next.id, rule: ruleIndex, matched, why: planned.why };
}

function matches(rule: RetryRule, code: string, kind: NumberKind): boolean {
  return rule.outcomes.includes(code) && (!rule.numberKinds || rule.numberKinds.includes(kind));
}
/** The next active number after `afterId` in order, wrapping round (the same one only when it is the only active one). */
function nextActive(numbers: readonly RetryNumber[], afterId: string, wrap: boolean): RetryNumber | null {
  const active = numbers.filter(n => n.active);
  if (!active.length) return null;
  const from = numbers.find(n => n.id === afterId)?.position ?? 0;
  return active.find(n => n.position > from) ?? (wrap ? active[0] : null);
}
function withCaps(input: RetryInput, at: number, why: RetryWhy[]): { at: Date; why: RetryWhy[] } {
  const free = capsFreeAt(input.personDials, input.caps, input.zone, new Date(at), why);
  return { at: free, why };
}

/** How many of `dials` fall in `t`'s local day (up to `t`) and in the 24 hours up to `t` — as the admission counts them. */
export function countsAt(dials: readonly Date[], zone: string, t: Date): { daily: number; rolling24h: number } {
  const at = t.getTime(), dayStart = localMidnight(localDateOf(at, zone), zone);
  let daily = 0, rolling24h = 0;
  for (const d of dials) {
    const x = d.getTime();
    if (x > at) continue;
    if (x >= dayStart) daily++;
    if (x > at - DAY) rolling24h++;
  }
  return { daily, rolling24h };
}

/**
 * The earliest instant at or after `from` where a new call would find neither cap reached: fewer than `daily` calls in
 * the callee's local day so far and fewer than `rolling24h` in the 24 hours before it. `why` gains the caps that moved it.
 */
export function capsFreeAt(dials: readonly Date[], caps: CampaignCaps, zone: string, from: Date, why: RetryWhy[] = []): Date {
  const sorted = dials.map(d => d.getTime()).sort((a, b) => a - b);
  let t = from.getTime();
  for (let guard = 0; guard < 400; guard++) {
    const c = countsAt(dials, zone, new Date(t));
    if (c.daily >= caps.daily) {
      t = localMidnight(addDays(localDateOf(t, zone), 1), zone);
      if (!why.includes("daily-cap")) why.push("daily-cap");
      continue;
    }
    if (c.rolling24h >= caps.rolling24h) {
      // The window holds `c.rolling24h` calls; it drops to cap − 1 once the oldest (count − cap + 1) of them are 24 h old.
      const inWindow = sorted.filter(x => x <= t && x > t - DAY);
      t = inWindow[inWindow.length - caps.rolling24h] + DAY;
      if (!why.includes("rolling-cap")) why.push("rolling-cap");
      continue;
    }
    return new Date(t);
  }
  throw new Error("caps_free_at_unbounded");
}

/**
 * The rules a new campaign starts with, for its set — data the admin edits: the system outcomes nobody reached, and the
 * set's own machine and callback outcomes that aren't terminal. Never a terminal or opt-out outcome, never `invalid-number`.
 */
export function defaultRetryRules(definition: OutcomeSetDefinition): RetryRule[] {
  const outcomes = definition.groups.flatMap(g => g.outcomes).filter(o => !o.flags.terminal && !o.flags.optOut);
  const machines = outcomes.filter(o => o.flags.machine).map(o => o.code);
  const callbacks = outcomes.filter(o => o.flags.callback && !o.flags.machine).map(o => o.code);
  return [
    { outcomes: ["busy"], numberKinds: null, delaysMinutes: [15, 60, 240], cap: 3, advance: false },
    { outcomes: ["no-answer", "cancelled-by-us"], numberKinds: null, delaysMinutes: [120, 1440], cap: 3, advance: true },
    { outcomes: ["network-failure", "failed"], numberKinds: null, delaysMinutes: [30, 240], cap: 2, advance: false },
    { outcomes: ["agent-lost"], numberKinds: null, delaysMinutes: [ABANDON_LOCKOUT_HOURS * 60], cap: 2, advance: false },
    ...(machines.length ? [{ outcomes: machines, numberKinds: null, delaysMinutes: [1440], cap: 2, advance: true }] : []),
    ...(callbacks.length ? [{ outcomes: callbacks, numberKinds: null, delaysMinutes: [1440], cap: 2, advance: false }] : []),
  ];
}

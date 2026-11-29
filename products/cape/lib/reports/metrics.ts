/**
 * The queue and contact figures of `02` v4 §11, pure: the projector folds
 * facts into buckets with these functions, and the reports API rolls buckets
 * up and computes rates with them. No database, so `metrics.test.ts` checks
 * every rule as the spec writes it.
 *
 * - §11.4: a visit is classed by its exit reason (the cause), under the T and
 *   S stamped at its entry (CV-2). Flags F1–F5 and F7 are off (M1; contract
 *   profiles are M4), so: short abandons are in no denominator; unserved
 *   (`timed-out`, `rejected-empty`, and an `unknown` exit — plan 02 §6) and
 *   failures are in the SL denominator as not met (EM-1, EM-3), never in the
 *   abandon denominator.
 * - MP-3: buckets keep numerators and denominators; every rate is recomputed
 *   from sums. MP-4: a zero denominator is `n/a` (null), never 0 or 1.
 * - MP-5 and stage 2a: a `bounded` wait is an upper bound. Uncertainty is
 *   resolved pessimistically and published: a bounded abandon ≥ S counts as
 *   abandoned (so the abandon rate is "at most", and SL "at least": it might
 *   have been a short abandon, in neither denominator), a bounded answer > T as
 *   not met (so SL is "at least"), and an average resting on a bounded wait is
 *   "at most". An `unknown` wait is counted, never averaged in as a zero, and
 *   never in the longest wait — which says how many it left out.
 */
export type Completeness = "observed" | "bounded" | "unknown";
export type VisitClass = "answered" | "abandoned" | "short" | "unserved" | "failure";

/** One queue visit that left, as the projector stores it (`report_visit_facts`). */
export interface VisitFact {
  visitId: string; interactionId: string; tenantId: string; clientId: string; queueId: string; numberId: string;
  /** BK-4: the UTC slot the visit left in. */
  slotStart: Date;
  exitReason: string; waitMs: number | null; completeness: Completeness;
  slThresholdSeconds: number; shortAbandonSeconds: number;
}

/** §11.4's class, by cause. Throws on an exit M1 does not class rather than guessing one. */
export function classifyVisit(v: Pick<VisitFact, "exitReason" | "waitMs" | "completeness" | "slThresholdSeconds" | "shortAbandonSeconds">):
  { class: VisitClass; slMet: boolean } {
  if ((v.waitMs === null) !== (v.completeness === "unknown")) throw new Error(`visit_wait_inconsistent: ${v.waitMs} ${v.completeness}`);
  switch (v.exitReason) {
    case "answered":
      // A bounded wait ≤ T is certainly met; an unknown one is not claimed as met.
      return { class: "answered", slMet: v.waitMs !== null && v.waitMs <= v.slThresholdSeconds * 1000 };
    case "abandoned":
      // Short only when the wait — or its upper bound — is under S. An unknown wait is never short.
      return { class: v.waitMs !== null && v.waitMs < v.shortAbandonSeconds * 1000 ? "short" : "abandoned", slMet: false };
    case "timed-out": case "rejected-empty": case "unknown":
      return { class: "unserved", slMet: false };
    case "system-failure":
      return { class: "failure", slMet: false };
    default:
      throw new Error(`visit_exit_unclassified: ${v.exitReason}`);
  }
}

/** What a bucket keeps: numerators, denominators' parts and the uncertainty counts (MP-3, MP-5). */
export interface VisitSums {
  /** Visits that left in the bucket (BK-4 counts a visit where it left). */
  entered: number; answered: number; slMet: number; abandoned: number; short: number;
  timedOut: number; rejectedEmpty: number; unknownExit: number; failure: number;
  sumWaitAnsweredMs: number; answeredWaitN: number; answeredBoundedN: number;
  /** Answered, counted not met, but only because the wait is bounded above T or unknown: SL is "at least". */
  slUncertainN: number;
  sumWaitAbandonedMs: number; abandonedWaitN: number; abandonedBoundedN: number;
  /** Counted abandoned, but might have been short (bounded or unknown wait): the abandon rate is "at most". */
  abandonedUncertainN: number;
  maxObservedWaitMs: number | null; maxBoundedWaitMs: number | null;
  boundedN: number; unknownN: number;
}
export const VISIT_SUM_KEYS = ["entered", "answered", "slMet", "abandoned", "short", "timedOut", "rejectedEmpty", "unknownExit", "failure",
  "sumWaitAnsweredMs", "answeredWaitN", "answeredBoundedN", "slUncertainN", "sumWaitAbandonedMs", "abandonedWaitN", "abandonedBoundedN",
  "abandonedUncertainN", "boundedN", "unknownN"] as const satisfies readonly (keyof VisitSums)[];

export const emptyVisitSums = (): VisitSums => ({ ...Object.fromEntries(VISIT_SUM_KEYS.map(k => [k, 0])) as Record<typeof VISIT_SUM_KEYS[number], number>,
  maxObservedWaitMs: null, maxBoundedWaitMs: null });

const maxOf = (a: number | null, b: number | null) => a === null ? b : b === null ? a : Math.max(a, b);

function addVisit(s: VisitSums, v: VisitFact) {
  const c = classifyVisit(v);
  const uncertain = v.completeness !== "observed";
  s.entered++;
  if (v.completeness === "bounded") s.boundedN++;
  if (v.completeness === "unknown") s.unknownN++;
  if (v.waitMs !== null) {
    if (v.completeness === "bounded") s.maxBoundedWaitMs = maxOf(s.maxBoundedWaitMs, v.waitMs);
    else s.maxObservedWaitMs = maxOf(s.maxObservedWaitMs, v.waitMs);
  }
  switch (c.class) {
    case "answered":
      s.answered++;
      if (c.slMet) s.slMet++; else if (uncertain) s.slUncertainN++;
      if (v.waitMs !== null) { s.sumWaitAnsweredMs += v.waitMs; s.answeredWaitN++; }
      if (v.completeness === "bounded") s.answeredBoundedN++;
      break;
    case "abandoned":
      s.abandoned++;
      if (uncertain) s.abandonedUncertainN++;
      if (v.waitMs !== null) { s.sumWaitAbandonedMs += v.waitMs; s.abandonedWaitN++; }
      if (v.completeness === "bounded") s.abandonedBoundedN++;
      break;
    case "short": s.short++; break;
    case "unserved":
      if (v.exitReason === "timed-out") s.timedOut++; else if (v.exitReason === "rejected-empty") s.rejectedEmpty++; else s.unknownExit++;
      break;
    case "failure": s.failure++; break;
  }
}

/** A bucket's key: never two clients, lines, queues, slots or configuration versions in one row. */
export interface VisitBucketKey { tenantId: string; clientId: string; queueId: string; numberId: string; slotStart: Date; slThresholdSeconds: number; shortAbandonSeconds: number }
export type VisitBucket = VisitBucketKey & VisitSums;

/** Facts → buckets, one per key (`report_visit_buckets`). */
export function foldVisits(facts: VisitFact[]): VisitBucket[] {
  const out = new Map<string, VisitBucket>();
  for (const f of facts) {
    const key = [f.clientId, f.queueId, f.numberId, f.slotStart.getTime(), f.slThresholdSeconds, f.shortAbandonSeconds].join("|");
    let b = out.get(key);
    if (!b) out.set(key, b = { tenantId: f.tenantId, clientId: f.clientId, queueId: f.queueId, numberId: f.numberId, slotStart: f.slotStart,
      slThresholdSeconds: f.slThresholdSeconds, shortAbandonSeconds: f.shortAbandonSeconds, ...emptyVisitSums() });
    addVisit(b, f);
  }
  return [...out.values()];
}

/** Buckets → one set of sums (MP-3: sum the parts, never average averages). Keys are dropped. */
export function sumVisits(rows: VisitSums[]): VisitSums {
  const s = emptyVisitSums();
  for (const r of rows) {
    for (const k of VISIT_SUM_KEYS) s[k] += Number(r[k]);
    s.maxObservedWaitMs = maxOf(s.maxObservedWaitMs, r.maxObservedWaitMs === null ? null : Number(r.maxObservedWaitMs));
    s.maxBoundedWaitMs = maxOf(s.maxBoundedWaitMs, r.maxBoundedWaitMs === null ? null : Number(r.maxBoundedWaitMs));
  }
  return s;
}

/** A rate from its parts. `value` is null — n/a — on a zero denominator (MP-4). `bound` says which way it may be wrong. */
export interface Rate { num: number; den: number; value: number | null; bound: "at-least" | "at-most" | null }
export const rate = (num: number, den: number, bound: Rate["bound"] = null): Rate => ({ num, den, value: den === 0 ? null : num / den, bound: den === 0 ? null : bound });
/** An average duration: `n` waits under it, `missing` counted but with no wait (unknown), `atMost` when any is an upper bound. */
export interface Average { ms: number | null; n: number; missing: number; atMost: boolean }

export interface VisitFigures {
  entered: number; answered: number; slMet: number; abandoned: number; short: number;
  unserved: { total: number; timedOut: number; rejectedEmpty: number; unknownExit: number };
  /** null = not measured: Cape's engine produces no `system-failure` exit yet (QM-1). Never published as 0. */
  failure: number | null;
  serviceLevel: Rate; abandonRate: Rate;
  /** Plan 02 §6: answered ÷ entered, labelled exactly that — not the spec's agent answer rate. */
  answeredOfEntered: Rate;
  asa: Average; avgAbandon: Average;
  longestWait: { ms: number | null; atMost: boolean; missing: number };
  bounded: number; unknown: number;
}

/** §11.4's formulas over summed buckets, flags off. */
export function visitFigures(s: VisitSums, opts: { failureMeasured?: boolean } = {}): VisitFigures {
  const unserved = s.timedOut + s.rejectedEmpty + s.unknownExit;
  const longest = maxOf(s.maxObservedWaitMs, s.maxBoundedWaitMs);
  return {
    entered: s.entered, answered: s.answered, slMet: s.slMet, abandoned: s.abandoned, short: s.short,
    unserved: { total: unserved, timedOut: s.timedOut, rejectedEmpty: s.rejectedEmpty, unknownExit: s.unknownExit },
    failure: opts.failureMeasured || s.failure > 0 ? s.failure : null,
    // "At least" when an answer was counted not met only for want of an exact wait, and when an abandon was counted
    // abandoned only for want of one: a bounded or unknown wait at or over S may really have been under S, and a short
    // abandon is in neither denominator (F1 off) — so the true SL can only be higher (review 4a I2).
    serviceLevel: rate(s.slMet, s.answered + s.abandoned + unserved + s.failure, s.slUncertainN + s.abandonedUncertainN > 0 ? "at-least" : null),
    abandonRate: rate(s.abandoned, s.answered + s.abandoned, s.abandonedUncertainN > 0 ? "at-most" : null),
    answeredOfEntered: rate(s.answered, s.entered),
    asa: { ms: s.answeredWaitN ? s.sumWaitAnsweredMs / s.answeredWaitN : null, n: s.answeredWaitN, missing: s.answered - s.answeredWaitN, atMost: s.answeredBoundedN > 0 },
    avgAbandon: { ms: s.abandonedWaitN ? s.sumWaitAbandonedMs / s.abandonedWaitN : null, n: s.abandonedWaitN, missing: s.abandoned - s.abandonedWaitN,
      atMost: s.abandonedBoundedN > 0 },
    // `missing`: visits whose wait is unknown and so not in the maximum — any of them may have waited longer (review 4a M3).
    longestWait: { ms: longest, atMost: s.maxBoundedWaitMs !== null && (s.maxObservedWaitMs === null || s.maxBoundedWaitMs > s.maxObservedWaitMs),
      missing: s.unknownN },
    bounded: s.boundedN, unknown: s.unknownN,
  };
}

export interface DefinitionVersion { slThresholdSeconds: number; shortAbandonSeconds: number; visits: number }
/** The configuration versions a set of buckets spans; more than one is "mixed definitions" (§11.4). */
export function definitionsOf(rows: { slThresholdSeconds: number; shortAbandonSeconds: number; entered: number }[]): { mixed: boolean; versions: DefinitionVersion[] } {
  const by = new Map<string, DefinitionVersion>();
  for (const r of rows) {
    if (!Number(r.entered)) continue;
    const key = `${r.slThresholdSeconds}|${r.shortAbandonSeconds}`;
    const v = by.get(key) ?? { slThresholdSeconds: Number(r.slThresholdSeconds), shortAbandonSeconds: Number(r.shortAbandonSeconds), visits: 0 };
    v.visits += Number(r.entered);
    by.set(key, v);
  }
  const versions = [...by.values()].sort((a, b) => a.slThresholdSeconds - b.slThresholdSeconds || a.shortAbandonSeconds - b.shortAbandonSeconds);
  return { mixed: versions.length > 1, versions };
}

/** §4.11's missed-call facts: every contact outcome no agent served. */
export const MISSED_OUTCOMES = ["abandoned", "voicemail", "timed-out", "closed-hours", "rejected", "unserved-unknown"] as const;
export type MissedOutcome = typeof MISSED_OUTCOMES[number];
/** A contact bucket row: closed contacts by outcome, end cause and how the caller's number arrived. */
export interface ContactRow { outcome: string; endCause: string; numberClass: string; contacts: number }

export function contactFigures(rows: ContactRow[]) {
  const byOutcome: Record<string, number> = {}, byEndCause: Record<string, number> = {};
  const missed = { total: 0, presented: 0, withheld: 0, unrecognised: 0, unknown: 0, voicemails: 0,
    byOutcome: Object.fromEntries(MISSED_OUTCOMES.map(o => [o, 0])) as Record<MissedOutcome, number> };
  let contacts = 0;
  for (const r of rows) {
    const n = Number(r.contacts);
    contacts += n;
    byOutcome[r.outcome] = (byOutcome[r.outcome] ?? 0) + n;
    byEndCause[r.endCause] = (byEndCause[r.endCause] ?? 0) + n;
    if (!(MISSED_OUTCOMES as readonly string[]).includes(r.outcome)) continue;
    missed.total += n;
    missed.byOutcome[r.outcome as MissedOutcome] += n;
    if (r.outcome === "voicemail") missed.voicemails += n;
    const cls = r.numberClass === "presented" || r.numberClass === "withheld" || r.numberClass === "unrecognised" ? r.numberClass : "unknown";
    missed[cls] += n;
  }
  return { contacts, byOutcome, byEndCause, missed };
}

/** One contact's first-contact facts (QM-3): its first queue, whether any visit was answered, and the waits of all its visits summed. */
export function firstContactOf(visits: { queueId: string; enteredAt: Date; exitReason: string; waitMs: number | null; completeness: Completeness }[]):
  { firstQueueId: string; served: boolean; waitMs: number | null; completeness: Completeness } | null {
  if (!visits.length) return null;
  const ordered = [...visits].sort((a, b) => a.enteredAt.getTime() - b.enteredAt.getTime());
  const unknown = ordered.some(v => v.waitMs === null || v.completeness === "unknown");
  return { firstQueueId: ordered[0].queueId, served: ordered.some(v => v.exitReason === "answered"),
    waitMs: unknown ? null : ordered.reduce((t, v) => t + v.waitMs!, 0),
    completeness: unknown ? "unknown" : ordered.some(v => v.completeness === "bounded") ? "bounded" : "observed" };
}

export interface FirstContactSums { contacts: number; served: number; sumServedWaitMs: number; servedWaitN: number; servedBoundedN: number; unknownN: number }
export function firstContactFigures(s: FirstContactSums) {
  return { contacts: s.contacts, served: s.served, servedRate: rate(s.served, s.contacts),
    servedWait: { ms: s.servedWaitN ? s.sumServedWaitMs / s.servedWaitN : null, n: s.servedWaitN, missing: s.served - s.servedWaitN, atMost: s.servedBoundedN > 0 } satisfies Average };
}

export interface WorklistSums { created: number; done: number; sumClearMs: number; maxClearMs: number | null }
/** Worklist items cleared and how long they took (done − created, both our clock). Not §11.7's callback speed (plan 02 §6). */
export function worklistFigures(s: WorklistSums) {
  return { created: s.created, done: s.done, meanClearMs: s.done ? s.sumClearMs / s.done : null, maxClearMs: s.maxClearMs };
}

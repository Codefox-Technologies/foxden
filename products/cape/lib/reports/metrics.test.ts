import { describe, expect, it } from "vitest";
import { classifyVisit, contactFigures, definitionsOf, emptyVisitSums, firstContactOf, foldVisits, MISSED_OUTCOMES, rate, sumVisits, visitFigures,
  type VisitFact, type VisitSums } from "./metrics";

/**
 * `02` v4 §11.1 and §11.4, written from the spec text before the code (stage
 * 4a). T = 20 s and S = 5 s (D5; `03` §12.1); flags F1–F5 and F7 all off.
 *
 *  | Exit reason (cause)  | Class   | Entered | Answered | SL num | SL den | Abandoned | Abandon den | Short | ASA | Avg abandon |
 *  | answered, wait ≤ T   | answered| ✓ | ✓ | ✓ | ✓ |   | ✓ |   | ✓ |   |
 *  | answered, wait > T   | answered| ✓ | ✓ |   | ✓ |   | ✓ |   | ✓ |   |
 *  | abandoned, wait ≥ S  | abandoned| ✓ |  |   | ✓ | ✓ | ✓ |   |   | ✓ |
 *  | abandoned, wait < S  | short   | ✓ |   |   | F1|   | F1| ✓ |   |   |
 *  | timed-out            | unserved| ✓ |   |   | ✓ (not met, not configurable off) | | F5 | | | |
 *  | rejected-empty …     | unserved| ✓ |   |   | ✓ (not met) |   | F5 |   |   |   |
 *  | system-failure       | failure | ✓ |   |   | ✓ (not met) |   |    |   |   |   |
 *
 *  - "Abandon rate = Abandoned ÷ Abandon den. By default the denominator is Answered + Abandoned."
 *  - "SL = SL num ÷ SL den. By default the denominator is Answered + Abandoned + Unserved + Failure."
 *  - "ASA = Σ wait of answered visits ÷ Answered. Average abandon time = Σ wait of abandoned visits ÷ Abandoned.
 *    Max wait is the largest wait among all live visits that left."
 *  - "The short-abandon, …, unserved and failure counts are always published beside the rates, as are the
 *    `bounded` and `unknown` contribution counts (MP-5)."
 *  - MP-3 "rates are always recomputed from sums. Averages of averages are never used."
 *  - MP-4 "A rate with a zero denominator is `n/a`, never 0% or 100%."
 *  - "Each visit is classified under the version stamped at its entry. Buckets store sums per configuration
 *    version, so a rollup across a change sums the parts and each visit is judged by its own rules; the report
 *    marks the boundary 'mixed definitions'."
 *  - Plan 02 §6: an `unknown` exit is unserved (OC's `unserved-unknown`: "published as unserved, never as
 *    abandoned"); a bounded abandoned wait ≥ S is not short. Stage 2a: `bounded` is an upper bound ("at most").
 *  - QM-1/QM-4: Cape's engine produces no `system-failure` yet — failures are "not measured", never a 0.
 */
const T = 20, S = 5;
let n = 0;
function visit(exitReason: string, waitMs: number | null, completeness: "observed" | "bounded" | "unknown" = waitMs === null ? "unknown" : "observed",
  patch: Partial<VisitFact> = {}): VisitFact {
  n++;
  return { visitId: `qvs_${n}`, interactionId: `int_${n}`, tenantId: "tnt_a", clientId: "cli_a", queueId: "que_a", numberId: "num_a",
    slotStart: new Date("2026-10-08T08:00:00Z"), exitReason, waitMs, completeness, slThresholdSeconds: T, shortAbandonSeconds: S, ...patch };
}
const sums = (...facts: VisitFact[]) => sumVisits(foldVisits(facts));

describe("§11.4: every exit is classed by its cause", () => {
  it("answered, wait ≤ T (20 s exactly included): answered, SL num and den, abandon den, ASA", () => {
    expect(classifyVisit(visit("answered", 20_000))).toEqual({ class: "answered", slMet: true });
    const s = sums(visit("answered", 12_000), visit("answered", 20_000));
    expect(s).toMatchObject({ entered: 2, answered: 2, slMet: 2, abandoned: 0, short: 0, sumWaitAnsweredMs: 32_000, answeredWaitN: 2 });
    const f = visitFigures(s);
    expect(f.serviceLevel).toMatchObject({ num: 2, den: 2, value: 1 });
    expect(f.abandonRate).toMatchObject({ num: 0, den: 2, value: 0 });
    expect(f.asa).toMatchObject({ ms: 16_000, n: 2, atMost: false });
    expect(f.avgAbandon.ms).toBeNull();
  });

  it("answered, wait > T: answered, in both denominators, not in SL num; in ASA", () => {
    expect(classifyVisit(visit("answered", 20_001))).toEqual({ class: "answered", slMet: false });
    const f = visitFigures(sums(visit("answered", 30_000)));
    expect(f.serviceLevel).toMatchObject({ num: 0, den: 1, value: 0 });
    expect(f.abandonRate).toMatchObject({ num: 0, den: 1 });
    expect(f.asa.ms).toBe(30_000);
  });

  it("abandoned, wait ≥ S (5 s exactly included): abandoned, SL den (not met), abandon num and den, average abandon time", () => {
    expect(classifyVisit(visit("abandoned", 5_000))).toEqual({ class: "abandoned", slMet: false });
    const s = sums(visit("abandoned", 5_000), visit("abandoned", 15_000));
    expect(s).toMatchObject({ entered: 2, abandoned: 2, short: 0, sumWaitAbandonedMs: 20_000, abandonedWaitN: 2 });
    const f = visitFigures(s);
    expect(f.serviceLevel).toMatchObject({ num: 0, den: 2, value: 0 });
    expect(f.abandonRate).toMatchObject({ num: 2, den: 2, value: 1 });
    expect(f.avgAbandon).toMatchObject({ ms: 10_000, n: 2 });
    expect(f.asa.ms).toBeNull();
  });

  it("abandoned, wait < S: short — counted beside the rates, in neither denominator (F1 off)", () => {
    expect(classifyVisit(visit("abandoned", 4_999))).toEqual({ class: "short", slMet: false });
    const f = visitFigures(sums(visit("abandoned", 4_999), visit("answered", 1_000)));
    expect(f.short).toBe(1);
    expect(f.entered).toBe(2);
    expect(f.serviceLevel).toMatchObject({ num: 1, den: 1 });
    expect(f.abandonRate).toMatchObject({ num: 0, den: 1 });
    expect(f.avgAbandon.ms).toBeNull();
  });

  it("timed-out: unserved — in the SL denominator as not met (EM-1), not in the abandon denominator (F5 off)", () => {
    expect(classifyVisit(visit("timed-out", 121_000))).toEqual({ class: "unserved", slMet: false });
    const f = visitFigures(sums(visit("timed-out", 121_000), visit("answered", 3_000)));
    expect(f.unserved).toEqual({ total: 1, timedOut: 1, rejectedEmpty: 0, unknownExit: 0 });
    expect(f.serviceLevel).toMatchObject({ num: 1, den: 2, value: 0.5 });
    expect(f.abandonRate).toMatchObject({ num: 0, den: 1 });
  });

  it("rejected-empty (MW-2: nobody logged in): unserved, in the SL denominator as not met", () => {
    expect(classifyVisit(visit("rejected-empty", 0))).toEqual({ class: "unserved", slMet: false });
    const f = visitFigures(sums(visit("rejected-empty", 0)));
    expect(f.unserved).toMatchObject({ total: 1, rejectedEmpty: 1 });
    expect(f.serviceLevel).toMatchObject({ num: 0, den: 1, value: 0 });
    expect(f.abandonRate).toMatchObject({ num: 0, den: 0, value: null });
  });

  it("an `unknown` exit is unserved — never abandoned — and carries no wait", () => {
    expect(classifyVisit(visit("unknown", null))).toEqual({ class: "unserved", slMet: false });
    const f = visitFigures(sums(visit("unknown", null)));
    expect(f).toMatchObject({ abandoned: 0, unserved: { total: 1, unknownExit: 1 }, unknown: 1 });
    expect(f.serviceLevel).toMatchObject({ num: 0, den: 1 });
  });

  it("system-failure: the failure class, in the SL denominator as not met, never in the abandon denominator", () => {
    expect(classifyVisit(visit("system-failure", null))).toEqual({ class: "failure", slMet: false });
    const f = visitFigures(sums(visit("system-failure", null), visit("answered", 1_000)), { failureMeasured: true });
    expect(f.failure).toBe(1);
    expect(f.serviceLevel).toMatchObject({ num: 1, den: 2 });
    expect(f.abandonRate).toMatchObject({ num: 0, den: 1 });
  });

  it("an exit reason §11.4 does not class at M1 is refused, never guessed into a class", () => {
    expect(() => classifyVisit(visit("overflowed", 1_000))).toThrow(/overflowed/);
    expect(() => classifyVisit(visit("answered", null, "observed"))).toThrow();
  });

  it("the longest wait is the largest among all visits that left — short, unserved and rejected included", () => {
    const f = visitFigures(sums(visit("answered", 9_000), visit("abandoned", 3_000), visit("timed-out", 121_000), visit("rejected-empty", 0)));
    expect(f.longestWait).toEqual({ ms: 121_000, atMost: false, missing: 0 });
    expect(visitFigures(sums(visit("abandoned", 2_000))).longestWait.ms).toBe(2_000);
    expect(visitFigures(emptyVisitSums()).longestWait).toEqual({ ms: null, atMost: false, missing: 0 });
  });

  it("answered ÷ entered is published as exactly that (plan 02 §6), n/a on nothing entered", () => {
    const f = visitFigures(sums(visit("answered", 1_000), visit("rejected-empty", 0), visit("abandoned", 2_000)));
    expect(f.answeredOfEntered).toMatchObject({ num: 1, den: 3 });
    expect(visitFigures(emptyVisitSums()).answeredOfEntered.value).toBeNull();
  });
});

describe("MP-5 / stage 2a: a bounded wait is an upper bound — figures resting on one say \"at most\", and uncertainty never flatters", () => {
  it("a bounded abandon ≥ S counts as abandoned (not short); the abandon rate and average abandon time are \"at most\"", () => {
    expect(classifyVisit(visit("abandoned", 21_457, "bounded"))).toEqual({ class: "abandoned", slMet: false });
    const f = visitFigures(sums(visit("abandoned", 21_457, "bounded"), visit("answered", 4_000)));
    expect(f).toMatchObject({ abandoned: 1, short: 0, bounded: 1 });
    expect(f.abandonRate).toMatchObject({ num: 1, den: 2, bound: "at-most" });
    expect(f.avgAbandon).toMatchObject({ ms: 21_457, atMost: true });
    expect(f.longestWait).toEqual({ ms: 21_457, atMost: true, missing: 0 });
    // …and SL is "at least": the real wait may have been under S, a short abandon, in neither denominator (review 4a I2).
    expect(f.serviceLevel).toMatchObject({ num: 1, den: 2, bound: "at-least" });
  });

  it("review 4a I2: one answer at 10 s and one abandon bounded at 6 s (T 20, S 5) — SL 1/2 is \"at least\" (it may be 1/1)", () => {
    const f = visitFigures(sums(visit("answered", 10_000), visit("abandoned", 6_000, "bounded")));
    expect(f.serviceLevel).toMatchObject({ num: 1, den: 2, value: 0.5, bound: "at-least" });
    expect(f.abandonRate).toMatchObject({ num: 1, den: 2, bound: "at-most" });
    expect(visitFigures(sums(visit("answered", 10_000), visit("abandoned", null))).serviceLevel.bound).toBe("at-least");
    // An observed abandon ≥ S is certain: no bound.
    expect(visitFigures(sums(visit("answered", 10_000), visit("abandoned", 6_000))).serviceLevel.bound).toBeNull();
  });

  it("a bounded abandon under S is certainly short (its upper bound is under S)", () => {
    expect(classifyVisit(visit("abandoned", 4_000, "bounded")).class).toBe("short");
  });

  it("a bounded answer ≤ T is certainly met; one > T is counted not met and the SL is \"at least\"", () => {
    expect(classifyVisit(visit("answered", 19_000, "bounded"))).toEqual({ class: "answered", slMet: true });
    expect(classifyVisit(visit("answered", 25_000, "bounded"))).toEqual({ class: "answered", slMet: false });
    const sure = visitFigures(sums(visit("answered", 19_000, "bounded")));
    expect(sure.serviceLevel.bound).toBeNull();
    expect(sure.asa).toMatchObject({ ms: 19_000, atMost: true });
    const unsure = visitFigures(sums(visit("answered", 25_000, "bounded"), visit("answered", 1_000)));
    expect(unsure.serviceLevel).toMatchObject({ num: 1, den: 2, bound: "at-least" });
  });

  it("an observed maximum at least as long as every bounded one is exact, not \"at most\"", () => {
    expect(visitFigures(sums(visit("abandoned", 10_000, "bounded"), visit("timed-out", 121_000))).longestWait).toEqual({ ms: 121_000, atMost: false, missing: 0 });
  });

  it("review 4a M3: the longest wait says how many unknown waits it left out — any of them may have been longer", () => {
    const f = visitFigures(sums(visit("answered", 10_000), visit("unknown", null)));
    expect(f.longestWait).toEqual({ ms: 10_000, atMost: false, missing: 1 });
  });

  it("an unknown wait is counted (unknown), never averaged in as zero: an abandon of unknown wait is abandoned, not short", () => {
    expect(classifyVisit(visit("abandoned", null))).toEqual({ class: "abandoned", slMet: false });
    expect(classifyVisit(visit("answered", null))).toEqual({ class: "answered", slMet: false });
    const f = visitFigures(sums(visit("abandoned", null), visit("abandoned", 8_000), visit("answered", null), visit("answered", 2_000)));
    expect(f).toMatchObject({ answered: 2, abandoned: 2, unknown: 2 });
    expect(f.avgAbandon).toMatchObject({ ms: 8_000, n: 1, missing: 1 });
    expect(f.asa).toMatchObject({ ms: 2_000, n: 1, missing: 1 });
    expect(f.abandonRate.bound).toBe("at-most");
    expect(f.serviceLevel).toMatchObject({ num: 1, den: 4, bound: "at-least" });
  });
});

describe("MP-3 / MP-4: rates come from summed numerators and denominators; a zero denominator is n/a", () => {
  it("two buckets of 1/1 and 0/9 give 10%, not the 50% an average of averages would", () => {
    const b1 = foldVisits([visit("answered", 3_000, "observed", { slotStart: new Date("2026-10-08T08:00:00Z") })]);
    const b2 = foldVisits(Array.from({ length: 9 }, () => visit("answered", 45_000, "observed", { slotStart: new Date("2026-10-08T08:15:00Z") })));
    expect(b1).toHaveLength(1);
    expect(b2).toHaveLength(1);
    const f = visitFigures(sumVisits([...b1, ...b2]));
    expect(f.serviceLevel).toMatchObject({ num: 1, den: 10, value: 0.1 });
    expect(f.asa.ms).toBe((3_000 + 9 * 45_000) / 10);
  });

  it("n/a is null — never 0 or 1 — for every rate and average with nothing under it", () => {
    expect(rate(0, 0)).toEqual({ num: 0, den: 0, value: null, bound: null });
    const f = visitFigures(emptyVisitSums());
    expect([f.serviceLevel.value, f.abandonRate.value, f.answeredOfEntered.value, f.asa.ms, f.avgAbandon.ms]).toEqual([null, null, null, null, null]);
    // Only short abandons: both denominators are empty (F1 off), so both rates are n/a.
    const shortOnly = visitFigures(sums(visit("abandoned", 1_000)));
    expect([shortOnly.serviceLevel.value, shortOnly.abandonRate.value]).toEqual([null, null]);
  });

  it("failures Cape cannot yet measure are null (\"not measured\"), never published as 0", () => {
    expect(visitFigures(sums(visit("answered", 1_000))).failure).toBeNull();
    expect(visitFigures(sums(visit("answered", 1_000)), { failureMeasured: true }).failure).toBe(0);
  });
});

describe("configuration versions: each visit is judged by the T and S stamped at its entry; a range across a change is \"mixed definitions\"", () => {
  it("buckets keep one row per (T, S); a 25 s answer is met under T = 30 and not under T = 20; the rollup sums the parts", () => {
    const rows = foldVisits([visit("answered", 25_000, "observed", { slThresholdSeconds: 30 }), visit("answered", 25_000)]);
    expect(rows).toHaveLength(2);
    expect(rows.map(r => [r.slThresholdSeconds, r.slMet]).sort()).toEqual([[20, 0], [30, 1]]);
    expect(visitFigures(sumVisits(rows)).serviceLevel).toMatchObject({ num: 1, den: 2 });
    expect(definitionsOf(rows)).toEqual({ mixed: true, versions: [{ slThresholdSeconds: 20, shortAbandonSeconds: 5, visits: 1 }, { slThresholdSeconds: 30, shortAbandonSeconds: 5, visits: 1 }] });
  });

  it("a change of S alone is mixed too; one version is not", () => {
    const rows = foldVisits([visit("abandoned", 6_000, "observed", { shortAbandonSeconds: 8 }), visit("abandoned", 6_000)]);
    expect(visitFigures(sumVisits(rows))).toMatchObject({ short: 1, abandoned: 1 });
    expect(definitionsOf(rows).mixed).toBe(true);
    expect(definitionsOf(foldVisits([visit("answered", 1_000), visit("answered", 2_000)]))).toEqual({ mixed: false, versions: [{ slThresholdSeconds: 20, shortAbandonSeconds: 5, visits: 2 }] });
  });

  it("a fold groups by client, queue, line, slot and version — two clients never share a bucket", () => {
    const rows = foldVisits([visit("answered", 1_000), visit("answered", 1_000, "observed", { clientId: "cli_b", tenantId: "tnt_a" }),
      visit("answered", 1_000, "observed", { numberId: "num_b" }), visit("answered", 1_000, "observed", { queueId: "que_b" })]);
    expect(rows).toHaveLength(4);
    expect(rows.every(r => r.entered === 1)).toBe(true);
  });

  it("summing is associative: folding everything at once equals summing per-slot folds", () => {
    const facts = [visit("answered", 3_000), visit("abandoned", 9_000, "bounded"), visit("timed-out", 121_000),
      visit("answered", 22_000, "observed", { slotStart: new Date("2026-10-08T08:15:00Z") }), visit("unknown", null)];
    const whole: VisitSums = sumVisits(foldVisits(facts));
    const parts = sumVisits(facts.map(f => sumVisits(foldVisits([f]))));
    expect(parts).toEqual(whole);
  });
});

describe("contacts and missed calls (§4.11, §11.5; BK-4: counted where the interaction closed)", () => {
  it("missed = abandoned, voicemail, timed-out, closed-hours, rejected and unserved-unknown — never handled — split presented / withheld / unrecognised / no number recorded", () => {
    expect([...MISSED_OUTCOMES].sort()).toEqual(["abandoned", "closed-hours", "rejected", "timed-out", "unserved-unknown", "voicemail"]);
    const f = contactFigures([
      { outcome: "handled", endCause: "customer-disconnect", numberClass: "presented", contacts: 5 },
      { outcome: "voicemail", endCause: "voicemail-completed", numberClass: "presented", contacts: 3 },
      { outcome: "abandoned", endCause: "customer-disconnect", numberClass: "withheld", contacts: 1 },
      { outcome: "rejected", endCause: "unknown", numberClass: "unrecognised", contacts: 1 },
      { outcome: "unclassified", endCause: "unknown", numberClass: "presented", contacts: 2 },
      { outcome: "timed-out", endCause: "timed-out", numberClass: "unknown", contacts: 1 },
    ]);
    expect(f.contacts).toBe(13);
    expect(f.missed).toEqual({ total: 6, presented: 3, withheld: 1, unrecognised: 1, unknown: 1, voicemails: 3,
      byOutcome: { abandoned: 1, voicemail: 3, "timed-out": 1, "closed-hours": 0, rejected: 1, "unserved-unknown": 0 } });
    expect(f.byOutcome).toEqual({ handled: 5, voicemail: 3, abandoned: 1, rejected: 1, unclassified: 2, "timed-out": 1 });
    expect(f.byEndCause).toEqual({ "customer-disconnect": 6, "voicemail-completed": 3, unknown: 3, "timed-out": 1 });
  });
});

describe("QM-3: the first-contact view counts each contact once, against the queue it first entered", () => {
  it("§11.9 B: a blind transfer Q1 (15 s, met) → Q2 (40 s): one contact, first queue Q1, end-to-end wait 55 s, served", () => {
    const fc = firstContactOf([
      { queueId: "que_q2", enteredAt: new Date("2026-10-08T09:04:00Z"), exitReason: "answered", waitMs: 40_000, completeness: "observed" },
      { queueId: "que_q1", enteredAt: new Date("2026-10-08T09:00:00Z"), exitReason: "answered", waitMs: 15_000, completeness: "observed" },
    ]);
    expect(fc).toEqual({ firstQueueId: "que_q1", served: true, waitMs: 55_000, completeness: "observed" });
  });

  it("the end-to-end wait is as uncertain as its least certain part; a contact never answered is not served", () => {
    expect(firstContactOf([{ queueId: "q", enteredAt: new Date(0), exitReason: "abandoned", waitMs: 9_000, completeness: "bounded" }]))
      .toEqual({ firstQueueId: "q", served: false, waitMs: 9_000, completeness: "bounded" });
    expect(firstContactOf([{ queueId: "q", enteredAt: new Date(0), exitReason: "answered", waitMs: 2_000, completeness: "observed" },
      { queueId: "q", enteredAt: new Date(1), exitReason: "unknown", waitMs: null, completeness: "unknown" }]))
      .toEqual({ firstQueueId: "q", served: true, waitMs: null, completeness: "unknown" });
    expect(firstContactOf([])).toBeNull();
  });
});

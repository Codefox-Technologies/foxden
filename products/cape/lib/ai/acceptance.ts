/**
 * §2.5's acceptance rule for pre-filling an outcome (`00` §5 Q4; plan 05 A2), pure. Read by
 * `scripts/ai-eval/outcome-acceptance.ts` — the only writer of `outcome_prefill_gates` — and by its tests.
 *
 * Per outcome of one outcome-set version, on a held-out set of calls labelled **blind** by people who did not
 * calibrate the prompt:
 *  - recall ≥ 0.85 — of the calls that truly ended this way, the hint said so for at least 85%;
 *  - false flags ≤ 10% — of the calls the hint said ended this way, at most 10% did not;
 *  - at least 20 true cases.
 * An outcome passes only on all three. Labels by a calibrator, labels of a calibration call, `unclear` labels and calls
 * whose labellers disagree are left out (and counted, so the report says what was dropped and why). A call is measured
 * only against the analysis made by the model and prompt being accepted.
 */
import type { OutcomeFlags } from "@/lib/campaigns/types";

export const ACCEPTANCE = { minRecall: 0.85, maxFalseFlags: 0.10, minTrueCases: 20 } as const;

/**
 * Review 7c M-6: an outcome that does something when it is saved (`01` §1.3: opt-out writes the do-not-call list,
 * terminal stops a lead being called again, callback books one) is never pre-filled, whatever the measurement says —
 * a hint may not quietly become that decision. The agent can still take it as a hint with "Use AI suggestion".
 */
export const prefillable = (flags: Pick<OutcomeFlags, "optOut" | "terminal" | "callback">): boolean => !flags.optOut && !flags.terminal && !flags.callback;
export const SIDE_EFFECT_REFUSAL = "it does something when saved (opt-out, terminal or callback), so it is never pre-filled";

export interface LabelRow { interactionId: string; outcome: string; labelledBy: string }
export interface AnalysisRow { interactionId: string; suggestedOutcome: string | null }
export interface AcceptanceInput {
  outcomes: readonly string[];
  labels: LabelRow[];
  /** The analysis of each call's latest transcript, by the model and prompt under test. */
  analyses: AnalysisRow[];
  calibrators: string[];
  calibrationCalls: string[];
}
export interface OutcomeResult {
  outcome: string; trueCases: number; predicted: number; truePositives: number;
  recall: number | null; falseFlags: number | null; passed: boolean; refusals: string[];
}
export interface AcceptanceResult {
  outcomes: OutcomeResult[];
  measured: number;
  dropped: { calibrator: number; calibrationCall: number; unclear: number; disagreement: number; noAnalysis: number };
}

export function scoreAcceptance(input: AcceptanceInput): AcceptanceResult {
  const dropped = { calibrator: 0, calibrationCall: 0, unclear: 0, disagreement: 0, noAnalysis: 0 };
  const calibrators = new Set(input.calibrators), calibrationCalls = new Set(input.calibrationCalls);
  const byCall = new Map<string, Set<string>>();
  for (const l of input.labels) {
    if (calibrators.has(l.labelledBy)) { dropped.calibrator++; continue; }
    if (calibrationCalls.has(l.interactionId)) { dropped.calibrationCall++; continue; }
    if (l.outcome === "unclear") { dropped.unclear++; continue; }
    byCall.set(l.interactionId, (byCall.get(l.interactionId) ?? new Set()).add(l.outcome));
  }
  const predictions = new Map(input.analyses.map(a => [a.interactionId, a.suggestedOutcome ?? "unknown"]));
  const pairs: { truth: string; predicted: string }[] = [];
  for (const [call, outcomes] of byCall) {
    if (outcomes.size > 1) { dropped.disagreement++; continue; }
    const predicted = predictions.get(call);
    if (predicted === undefined) { dropped.noAnalysis++; continue; }
    pairs.push({ truth: [...outcomes][0], predicted });
  }
  const outcomes = input.outcomes.map(outcome => {
    const trueCases = pairs.filter(p => p.truth === outcome).length;
    const predicted = pairs.filter(p => p.predicted === outcome).length;
    const truePositives = pairs.filter(p => p.truth === outcome && p.predicted === outcome).length;
    const recall = trueCases ? truePositives / trueCases : null;
    const falseFlags = predicted ? (predicted - truePositives) / predicted : null;
    const refusals: string[] = [];
    if (trueCases < ACCEPTANCE.minTrueCases) refusals.push(`only ${trueCases} true cases (needs ${ACCEPTANCE.minTrueCases})`);
    if (recall === null || recall < ACCEPTANCE.minRecall) refusals.push(`recall ${recall === null ? "n/a" : recall.toFixed(3)} (needs ≥ ${ACCEPTANCE.minRecall})`);
    if (falseFlags === null || falseFlags > ACCEPTANCE.maxFalseFlags) refusals.push(`false flags ${falseFlags === null ? "n/a (never suggested)" : falseFlags.toFixed(3)} (needs ≤ ${ACCEPTANCE.maxFalseFlags})`);
    return { outcome, trueCases, predicted, truePositives, recall, falseFlags, passed: refusals.length === 0, refusals };
  });
  return { outcomes, measured: pairs.length, dropped };
}

import "server-only";
import type { ClassifyAnswer, ClassifyQuestion, ClassifyRequest } from "@codefox/shared/ai";
import { classify } from "@/lib/admin-llm";
import type { TranscriptSegment } from "@/lib/types";
import { boundedTail, EVIDENCE_MAX, HEADLINE_MAX, TAIL_LINE_CHARS, type AssistCardDraft } from "./ai";
import { CALL_TYPES } from "./call-type";
import { loadPack, type PackEntry } from "./pack";
import { speakerRole, type SpeakerRole, type SpeakerSides } from "./roles";

/**
 * The Jev decision pass (agent-assist-jev): the same "which pack entry, if
 * any" decision as ./ai's realtime-tier pass, asked of a classifier instead of a
 * writer. One request per pass carries every question — the documented
 * pattern is that a Choice picks WHICH entry and a Noul decides WHETHER, and
 * a "none" option inside the Choice breaks it (measured on our benchmark set).
 *
 * Still pointer-only: Jev picks an entry id and a line id, the headline is
 * the entry's curated `say:` line, and the evidence is that line's stored text.
 * Nothing Jev returns is displayed.
 */

/**
 * Thresholds, tuned to jev-1.13.0 and derived from our benchmark set: p50
 * ~235ms per request; needs_answer scored ≥0.80 on every real trigger and
 * ≤0.14 on every trap (rep pitch, small talk, rhetorical questions), so 0.5
 * sits in a wide gap. Version-specific — re-run the bench before moving the
 * model pin at the gateway.
 */
export const JEV_NEEDS_ANSWER_MIN = 0.5; // T1: whether
export const JEV_ENTRY_CONFIDENCE_MIN = 0.6; // T2: which
/** Four p50s of headroom; past it the realtime-tier fallback is the better bet. */
export const JEV_TIMEOUT_MS = 3_000;
/** needs_answer looks only at the newest lines: a card answers "just now". */
export const NEEDS_ANSWER_LINES = 3;
/** How many recent other-side lines trigger_line may choose from. */
export const TRIGGER_LINE_CANDIDATES = 5;
/** The help lane reads a slightly longer window: the ask may be a few lines back. */
export const HELP_TAIL_LINES = 10;

export type DecideMode = "pass" | "help";

/** One transcript line as Jev sees it; `id` is the segment seq as a string. */
export interface JevLine {
  id: string;
  role: SpeakerRole;
  speaker: string;
  text: string;
}

export type JevOutcome =
  | { kind: "card"; draft: AssistCardDraft }
  | {
      kind: "none";
      reason: "no_question" | "low_confidence" | "recently_shown" | "rep_line" | "unknown_entry" | "no_candidates";
    };

export interface JevDecision {
  provider: "jev";
  outcome: JevOutcome;
  /** Jev's call-type reading when it was asked; the caller applies the override rule. */
  callType: { choice: string; confidence: number } | null;
}

/**
 * The same bounded tail and speaker roles as the realtime-tier pass (./ai), so the two
 * providers judge the same window. Help keeps only its last HELP_TAIL_LINES.
 */
export function jevTail(
  segments: ReadonlyArray<TranscriptSegment & { seq: number }>,
  sides: SpeakerSides,
  mode: DecideMode,
): JevLine[] {
  const tail = boundedTail(segments);
  return (mode === "help" ? tail.slice(-HELP_TAIL_LINES) : tail).map((s) => ({
    id: String(s.seq),
    role: speakerRole(s, sides),
    speaker: s.speaker,
    text: s.text.slice(0, TAIL_LINE_CHARS),
  }));
}

function triggerCandidates(tail: readonly JevLine[]): JevLine[] {
  return tail.filter((line) => line.role !== "rep").slice(-TRIGGER_LINE_CANDIDATES);
}

// The suspicion rule is ASSIST_SYSTEM's (./ai), restated for a classifier.
const NEEDS_ANSWER = `In the last ${NEEDS_ANSWER_LINES} lines of \`transcript\`, did a line with role "prospect" ask a question or raise an objection or concern that the rep should answer now? Lines with role "rep" never count, even when they mention a topic. Treat role "unknown" with suspicion: count an "unknown" line only when it is unmistakably a buyer's question or objection.`;

const ENTRY_PASS = `Look only at the last ${NEEDS_ANSWER_LINES} lines of \`transcript\`. Which entry best answers what a line with role "prospect" (or an unmistakable buyer line with role "unknown") asked or objected to there?`;

const ENTRY_HELP = `The rep asked for help at the end of \`transcript\`. Which entry best answers what the other side (role "prospect" or "unknown") most recently asked, objected to, or raised?`;

const TRIGGER_LINE = `Which of these lines of \`transcript\` is the question or objection being answered? Answer with its id.`;

const CALL_TYPE_CRITERIA: Record<(typeof CALL_TYPES)[number], string | null> = {
  sales_discovery: "An external prospect is being sold to or scoped",
  client_delivery: "Working session with an existing client on delivery",
  internal_standup: "Only our own team, status updates or planning",
  other: null,
};

/**
 * Null when an automatic pass has no other-side line to point at: no card is
 * possible, so nothing is sent (and nothing is spent). Help still asks which
 * entry — the rep may be restating the ask themselves — just without a line.
 */
export function buildClassifyRequest(
  tail: readonly JevLine[],
  pack: readonly PackEntry[],
  options: { mode: DecideMode; askCallType: boolean },
): ClassifyRequest | null {
  const candidates = triggerCandidates(tail);
  if (options.mode === "pass" && candidates.length === 0) return null;
  const questions: Record<string, ClassifyQuestion> = {};
  if (options.mode === "pass") questions.needs_answer = { type: "noul", instructions: NEEDS_ANSWER };
  questions.entry = {
    type: "choice",
    instructions: options.mode === "help" ? ENTRY_HELP : ENTRY_PASS,
    criteria: Object.fromEntries(
      pack.map((entry) => [
        entry.id,
        `${entry.title}. Raised when the prospect asks or objects about: ${entry.triggers.join(", ")}.`,
      ]),
    ),
  };
  if (candidates.length > 0) {
    questions.trigger_line = {
      type: "choice",
      instructions: TRIGGER_LINE,
      criteria: Object.fromEntries(candidates.map((line) => [line.id, line.text])),
    };
  }
  if (options.askCallType && options.mode === "pass") {
    questions.call_type = {
      type: "choice",
      instructions: "What kind of call is `transcript`?",
      criteria: CALL_TYPE_CRITERIA,
    };
  }
  return { state: { transcript: tail }, questions, tier: "decide", timeoutMs: JEV_TIMEOUT_MS };
}

function noulOf(answer: ClassifyAnswer | undefined): number {
  return answer?.type === "noul" ? answer.noul : 0;
}

function choiceOf(answer: ClassifyAnswer | undefined): { choice: string; confidence: number } | null {
  return answer?.type === "choice" ? { choice: answer.choice, confidence: answer.confidence } : null;
}

/**
 * Pure. Automatic pass: card iff needs_answer ≥ T1, entry confidence ≥ T2, the
 * entry was not shown in the dedupe window, and the trigger line is an offered
 * other-side line (a rep line means Jev is pointing at the pitch — dropped).
 * Help: no T1 gate and no dedupe (the rep asked); a missing or rep trigger
 * line keeps the card without evidence rather than refusing an explicit ask.
 */
export function decideFromAnswers(
  answers: Record<string, ClassifyAnswer>,
  input: { tail: readonly JevLine[]; pack: readonly PackEntry[]; recent: ReadonlySet<string>; mode: DecideMode },
): JevOutcome {
  if (input.mode === "pass" && noulOf(answers.needs_answer) < JEV_NEEDS_ANSWER_MIN) {
    return { kind: "none", reason: "no_question" };
  }
  const entryAnswer = choiceOf(answers.entry);
  if (!entryAnswer || entryAnswer.confidence < JEV_ENTRY_CONFIDENCE_MIN) {
    return { kind: "none", reason: "low_confidence" };
  }
  const entry = input.pack.find((e) => e.id === entryAnswer.choice);
  if (!entry) return { kind: "none", reason: "unknown_entry" };
  if (input.mode === "pass" && input.recent.has(entry.id)) return { kind: "none", reason: "recently_shown" };
  const lineId = choiceOf(answers.trigger_line)?.choice;
  const line = triggerCandidates(input.tail).find((l) => l.id === lineId);
  if (!line && input.mode === "pass") return { kind: "none", reason: "rep_line" };
  return {
    kind: "card",
    draft: {
      factId: entry.id,
      headline: entry.say.slice(0, HEADLINE_MAX),
      evidence: line ? line.text.slice(0, EVIDENCE_MAX) : null,
    },
  };
}

/** One classify request → one decision. Errors propagate: the caller owns fallback. */
export async function runJevDecision(
  segments: ReadonlyArray<TranscriptSegment & { seq: number }>,
  recentFacts: ReadonlySet<string>,
  sides: SpeakerSides,
  options: { mode: DecideMode; askCallType: boolean; externalUserId?: string },
): Promise<JevDecision> {
  const pack = loadPack();
  const tail = jevTail(segments, sides, options.mode);
  const request = buildClassifyRequest(tail, pack, options);
  if (!request) return { provider: "jev", outcome: { kind: "none", reason: "no_candidates" }, callType: null };
  // The meeting's owner, whom Admin meters the decision on. Never part of the request's state.
  const { answers } = await classify(options.externalUserId ? { ...request, externalUserId: options.externalUserId } : request);
  return {
    provider: "jev",
    outcome: decideFromAnswers(answers, { tail, pack, recent: recentFacts, mode: options.mode }),
    callType: choiceOf(answers.call_type),
  };
}

/**
 * Which classifier failures fall back to the realtime-tier pass, as the code the
 * status line shows (`jev_fallback:<why>`); null means record the error and
 * do not fall back. Falls back on: no classifier configured (here or at the
 * gateway), a vendor failure the gateway relays (`upstream_*` — including the
 * vendor's own 429, which arrives as `admin_429:upstream_rate_limited`), a
 * 5xx, a malformed reply, and network/timeout. Not on the gateway's own 4xx
 * refusals (429 call/spend limits, 403 app disabled): it would refuse the
 * backup too.
 */
const UPSTREAM_FAILURE = /^admin_\d{3}:(upstream_(?:rate_limited|timeout|unreachable|malformed|5\d\d))$/;

export function jevFallbackCode(error: unknown): string | null {
  if (error instanceof SyntaxError) return "jev_fallback:malformed";
  if (!(error instanceof Error)) return null;
  const message = error.message;
  if (/provider_not_configured/.test(message)) return "jev_fallback:provider_not_configured";
  const upstream = message.match(UPSTREAM_FAILURE);
  if (upstream) return `jev_fallback:${upstream[1]}`;
  if (/classify_malformed/.test(message)) return "jev_fallback:malformed";
  const status = message.match(/^([\w-]+?_5\d\d)(?::|$)/);
  if (status) return `jev_fallback:${status[1].slice(0, 48)}`;
  if (error instanceof TypeError || error.name === "AbortError" || error.name === "TimeoutError") {
    return "jev_fallback:network";
  }
  return null;
}

import "server-only";
import { getMaxTranscriptSeq, getMeetingWorkerContextById, listTranscriptWindow } from "@/lib/db";
import { publish } from "@/lib/live";
import { boundedTail, runAssistPass, type AssistCardDraft } from "./ai";
import { HELP_TAIL_LINES, jevFallbackCode, runJevDecision } from "./decide";
import { errorCode } from "./pump";
import { loadSpeakerSides, NO_SIDES, type SpeakerSides } from "./roles";
import {
  countHelpRequests,
  getAssistState,
  insertAssistCard,
  recordHelpRequest,
  type AssistCard,
  type AssistCardProvider,
} from "./store";

/**
 * The "I need help" instant lane (agent-assist-jev). The rep pressed the
 * button, so this is the automatic pass minus everything that exists to keep
 * it quiet: no needs_answer gate, no call-type quieting, no 10-minute dedupe,
 * no arming required — only a live meeting. It still points only: a card is
 * a pack entry's `say:` line, or nothing, and a miss is recorded (as a count
 * and a timestamp) so the gap in the pack can be followed up.
 *
 * Runs inline in the request, not through the pump: the rep is waiting on it.
 */

export type AssistHelpResult =
  | { ok: true; card: AssistCard; reason: null }
  | { ok: true; card: null; reason: "no_pack_answer" }
  | { ok: false; code: string };

/** Same window read as a pass. The decision itself trims to HELP_TAIL_LINES. */
const WINDOW_LIMIT = 40;

/**
 * Bounds on the lane, per meeting: how often help runs in one call, as
 * product behaviour. Each press is a classify (or a realtime-tier completion
 * on fallback), so a held-down button must not become a stream of them: one
 * press decides at a time, presses are spaced, and a call gets a fixed number
 * of them (counted by the stored help_requests, so the cap survives a
 * restart). Arctic's AI limits and spend are Codefox Admin's (Admin → Usage).
 */
export const HELP_MIN_INTERVAL_MS = 3_000;
export const HELP_CAP = 60;
/** Past this many gate entries, idle ones are swept on the next press. */
const HELP_GATE_SWEEP_AT = 256;

/**
 * The in-flight lock and the last accepted press, keyed by meeting like the
 * pump's entries. Process-local, like the pump: Arctic runs as one process.
 */
const helpGates = new Map<string, { running: boolean; lastAt: number }>();

export function __resetHelpGatesForTests(): void {
  helpGates.clear();
}

/** Synchronous: the check and the claim happen with no await between them. */
function claimHelpGate(meetingId: string, now: number): "assist_help_busy" | "assist_help_too_soon" | null {
  const gate = helpGates.get(meetingId);
  if (gate?.running) return "assist_help_busy";
  if (gate && now - gate.lastAt < HELP_MIN_INTERVAL_MS) return "assist_help_too_soon";
  if (gate) {
    gate.running = true;
    return null;
  }
  if (helpGates.size >= HELP_GATE_SWEEP_AT) {
    for (const [id, g] of helpGates) if (!g.running && now - g.lastAt >= HELP_MIN_INTERVAL_MS) helpGates.delete(id);
  }
  helpGates.set(meetingId, { running: true, lastAt: Number.NEGATIVE_INFINITY });
  return null;
}

/** The interval runs from a press that reached a model; a refused one does not start it. */
function markHelpSpent(meetingId: string, at: number): void {
  const gate = helpGates.get(meetingId);
  if (gate) gate.lastAt = at;
}

function releaseHelpGate(meetingId: string): void {
  const gate = helpGates.get(meetingId);
  if (gate) gate.running = false;
}

async function decideHelp(
  segments: Awaited<ReturnType<typeof listTranscriptWindow>>,
  sides: SpeakerSides,
  owner: string | undefined,
): Promise<{ draft: AssistCardDraft | null; provider: AssistCardProvider }> {
  try {
    const decision = await runJevDecision(segments, new Set(), sides, { mode: "help", askCallType: false, externalUserId: owner });
    return { draft: decision.outcome.kind === "card" ? decision.outcome.draft : null, provider: "jev" };
  } catch (error) {
    if (!jevFallbackCode(error)) throw error;
    const window = boundedTail(segments).slice(-HELP_TAIL_LINES);
    return runAssistPass(window, new Set(), sides, "help", owner);
  }
}

export async function requestAssistHelp(meetingId: string, orgId: string): Promise<AssistHelpResult> {
  const began = Date.now();
  const refused = claimHelpGate(meetingId, began);
  if (refused) return { ok: false, code: refused };
  try {
    const state = await getAssistState(meetingId, orgId);
    if (!state) return { ok: false, code: "not_found" };
    if (state.ended) return { ok: false, code: "meeting_ended" };
    if ((await countHelpRequests(meetingId, orgId)) >= HELP_CAP) return { ok: false, code: "assist_help_capped" };
    const throughSeq = await getMaxTranscriptSeq(meetingId);
    const segments = throughSeq > 0 ? await listTranscriptWindow(meetingId, throughSeq, WINDOW_LIMIT) : [];
    const latest = segments[segments.length - 1];
    if (!latest) {
      await recordHelpRequest(meetingId, orgId, { answered: false });
      return { ok: true, card: null, reason: "no_pack_answer" };
    }
    const sides = await loadSpeakerSides(meetingId, orgId).catch(() => NO_SIDES);
    markHelpSpent(meetingId, began);
    // The meeting's owner, whom Admin meters the answer on. Attribution never fails a press.
    const owner = (await getMeetingWorkerContextById(meetingId).catch(() => null))?.createdBy ?? undefined;
    const { draft, provider } = await decideHelp(segments, sides, owner);
    if (!draft) {
      await recordHelpRequest(meetingId, orgId, { answered: false });
      return { ok: true, card: null, reason: "no_pack_answer" };
    }
    const card = await insertAssistCard(
      meetingId,
      orgId,
      {
        factId: draft.factId,
        headline: draft.headline,
        evidence: draft.evidence,
        triggerSeq: latest.seq,
        // A help card's clock is the press: latency_ms is press → card stored.
        triggerAt: new Date(began).toISOString(),
        latencyMs: Date.now() - began,
        provider,
      },
      { requireArmed: false },
    );
    // Refused only when the meeting stopped being live (or foreign) mid-request.
    if (!card) return { ok: false, code: "meeting_ended" };
    await recordHelpRequest(meetingId, orgId, { answered: true });
    publish(orgId, { topic: "extension", extension: "sidecar", id: meetingId });
    return { ok: true, card, reason: null };
  } catch (error) {
    // Codes only: this reaches the client, and provider text may quote the call.
    return { ok: false, code: errorCode(error, "assist_help_failed") };
  } finally {
    releaseHelpGate(meetingId);
  }
}

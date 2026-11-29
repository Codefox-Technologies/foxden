import "server-only";
import { getMeetingById } from "./db";
import { correctionLlmConfig } from "./corrections-config";
import type { CorrectionLlmConfig } from "./corrections-config";
import {
  CORRECTIONS_PER_MEETING_MAX,
  buildCorrectionPrompt,
  buildTermList,
  chunkTranscript,
  correctSegments,
  type CorrectionCandidate,
  type ExpandedCorrection,
} from "./corrections-engine";
import { correctWindow } from "./corrections-llm";
import { glossaryEntries } from "./glossary-store";
import { recordCorrections } from "./corrections-store";
import { meetingTerms } from "./meeting-terms";
import { getOrgRecord } from "./tenancy";
import type { GlossaryEntry } from "./glossary";
import type { Meeting } from "./types";

/**
 * `runCorrectionPass(meetingId)` (ARC-162): the whole local-LLM correction
 * pass for one ended meeting, load transcript to persisted corrections.
 *
 * WIRING: wired at exactly one point, `runCorrectionsAfterSwap` in
 * lib/retranscribe-queue.ts: after ARC-165's re-transcription swap succeeds
 * and before the enhance re-run is enqueued. The term list is the org's
 * curated glossary extended with ARC-166's per-meeting derived names
 * (`loadMeetingTerms` below, the default `loadTerms` dep: curated wins every
 * collision, and the meeting's own names sit behind it, already capped by
 * lib/meeting-terms.ts).
 *
 * Nothing here imports or edits lib/enhance-queue.ts, the bot webhook, or
 * lib/glossary.ts: this file stays the seam, not the wire.
 *
 * CPU budget: windows run strictly sequentially, one `/v1/chat/completions`
 * request at a time. The model server (Ollama / llama.cpp on this same box)
 * is the CPU consumer; this pass adds no concurrency of its own, so a batch
 * never competes with live STT beyond one core's worth of prompt waiting.
 * Run it off the live path (after the meeting ends).
 *
 * Privacy: transcript text from a meeting goes only to the locally configured
 * `TRANSCRIBE_LLM_URL` endpoint on the same box. No other destination exists
 * in this code path.
 */

export interface CorrectionPassResult {
  ran: boolean;
  /** Why not, when ran is false. Also a log surface, never shown to the model. */
  reason?: "disabled" | "meeting_not_found" | "no_transcript" | "no_terms" | "llm_failed";
  windows?: number;
  /** Raw candidates the model proposed across windows. */
  proposed?: number;
  /** Corrections persisted (new rows; ones already stored are not counted). */
  accepted?: number;
}

export interface CorrectionPassDeps {
  /** Overridable for tests. Default: the process env. */
  getConfig?: () => CorrectionLlmConfig | null;
  getMeeting?: (meetingId: string) => Promise<Meeting | null>;
  /**
   * The allowed terms, as glossary entries: the org's curated list extended
   * with this meeting's derived names. Default: `loadMeetingTerms` below.
   * Takes the meeting because the derived half reads its roster and title.
   */
  loadTerms?: (meeting: Meeting) => Promise<GlossaryEntry[]>;
  /** The model call itself. Default: correctWindow over the real endpoint. */
  askModel?: (cfg: CorrectionLlmConfig, prompt: { system: string; user: string }) => Promise<CorrectionCandidate[]>;
  record?: (meetingId: string, rows: ExpandedCorrection[]) => Promise<number>;
}

/** Same floor as the enhance queue: nothing to correct below it. */
const MIN_TRANSCRIPT_CHARS = 200;

/**
 * The pass's terms by default: the org's curated glossary, then the names on
 * THIS meeting (lib/meeting-terms.ts), which never shadow a curated term and
 * are already capped against the curated count. The org's own name rides in
 * with the derived half, exactly as the glossary API serves it to the view.
 */
async function loadMeetingTerms(meeting: Meeting): Promise<GlossaryEntry[]> {
  const curated = await glossaryEntries(meeting.orgId);
  const org = meeting.orgId ? await getOrgRecord(meeting.orgId).catch(() => null) : null;
  return meetingTerms(
    {
      title: meeting.title,
      participants: meeting.participants,
      invitedAttendees: meeting.invitedAttendees,
      speakerNames: meeting.speakerNames,
      detectedParticipants: meeting.detectedParticipants,
      orgName: org?.name ?? null,
    },
    curated,
  );
}

/** Names this meeting could have said: invitees, participants, speaker labels. */
function meetingNames(m: Meeting): string[] {
  const names: string[] = [];
  for (const a of m.invitedAttendees ?? []) if (a.displayName) names.push(a.displayName);
  names.push(...m.participants);
  if (m.speakerNames) names.push(...Object.values(m.speakerNames));
  return names;
}

function windowText(segments: Array<{ text: string }>): string {
  return segments.map((s) => s.text).join("\n");
}

/**
 * Run the pass. Feature off, no meeting, no transcript or no terms: a no-op
 * result, never a throw. A window whose model call fails is logged and
 * skipped; only when every window fails does the pass report llm_failed, so a
 * partial answer still lands and a re-run picks the rest up.
 */
export async function runCorrectionPass(meetingId: string, deps: CorrectionPassDeps = {}): Promise<CorrectionPassResult> {
  const cfg = (deps.getConfig ?? (() => correctionLlmConfig()))();
  if (!cfg) return { ran: false, reason: "disabled" };

  const meeting = await (deps.getMeeting ?? getMeetingById)(meetingId);
  if (!meeting) return { ran: false, reason: "meeting_not_found" };

  const segments = (meeting.transcript ?? []).map((s) => ({ segId: s.id, text: s.text }));
  const chars = segments.reduce((n, s) => n + s.text.length, 0);
  if (chars < MIN_TRANSCRIPT_CHARS) return { ran: false, reason: "no_transcript" };

  const glossary = await (deps.loadTerms ?? loadMeetingTerms)(meeting);
  const terms = buildTermList(glossary, meetingNames(meeting));
  if (terms.byReplacement.size === 0) return { ran: false, reason: "no_terms" };

  const windows = chunkTranscript(segments);
  const ask = deps.askModel ?? ((c, prompt) => correctWindow(c, prompt));
  const record = deps.record ?? recordCorrections;

  let proposed = 0;
  let acceptedTotal = 0;
  let failedWindows = 0;
  for (const window of windows) {
    if (acceptedTotal >= CORRECTIONS_PER_MEETING_MAX) break;
    let candidates;
    try {
      candidates = await ask(cfg, buildCorrectionPrompt(windowText(window), {
        title: meeting.title,
        names: meetingNames(meeting),
        terms: glossary,
      }));
    } catch (err) {
      failedWindows += 1;
      const detail = err instanceof Error ? err.message : "failed";
      console.warn(`[corrections] window failed for meeting ${meetingId}: ${detail}`);
      continue;
    }
    proposed += candidates.length;
    const outcome = correctSegments(window, candidates, terms);
    const room = CORRECTIONS_PER_MEETING_MAX - acceptedTotal;
    const accepted = outcome.accepted.slice(0, Math.max(0, room));
    acceptedTotal += await record(meetingId, accepted);
  }
  if (failedWindows === windows.length) return { ran: false, reason: "llm_failed", windows: windows.length, proposed };
  return { ran: true, windows: windows.length, proposed, accepted: acceptedTotal };
}

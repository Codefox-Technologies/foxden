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
 * Runs once after the re-transcription swap and before the notes are written again (`runCorrectionsAfterSwap`,
 * lib/retranscribe-queue.ts). One window at a time, never on the live path. Transcript text goes only to the
 * local `TRANSCRIBE_LLM_URL`.
 */

export interface CorrectionPassResult {
  ran: boolean;
  /** Why not, when ran is false. */
  reason?: "disabled" | "meeting_not_found" | "no_transcript" | "no_terms" | "llm_failed";
  windows?: number;
  proposed?: number;
  /** New rows only. */
  accepted?: number;
}

export interface CorrectionPassDeps {
  getConfig?: () => CorrectionLlmConfig | null;
  getMeeting?: (meetingId: string) => Promise<Meeting | null>;
  /** Default: `loadMeetingTerms`. Takes the meeting because the derived half reads its roster and title. */
  loadTerms?: (meeting: Meeting) => Promise<GlossaryEntry[]>;
  askModel?: (cfg: CorrectionLlmConfig, prompt: { system: string; user: string }) => Promise<CorrectionCandidate[]>;
  record?: (meetingId: string, rows: ExpandedCorrection[]) => Promise<number>;
}

/** The same floor as the enhance queue. */
const MIN_TRANSCRIPT_CHARS = 200;

/** The org's glossary first; the names on this meeting never shadow a curated term. */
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
 * Never throws: a no-op result when there is nothing to do. A failed window is skipped; only when all fail
 * does it report llm_failed.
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

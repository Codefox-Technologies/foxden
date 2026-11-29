import { z } from "zod/v3";

/**
 * The wrap-up's AI draft (plan 05 A3) and the transcript screens' shapes (A4). Types and one schema only —
 * browser-safe, read by the console, call detail, the worklist and the lead's blind labelling.
 *
 *   GET /api/agent/status?…&wrapup=<int_>   → gains `draft: WrapupDraft` (the busy console's existing 5 s read)
 *   POST /api/agent/wrapup { …, ai?: WrapUpAi } → `wrapup.recorded` gains `ai` (ids and booleans only)
 *   GET /api/calls/:id/transcript           → CallTranscript | 404 (access-logged `call.transcript_view`)
 *   GET /api/lead/labels/next               → { call: LabelCall | null, done: { mine: number; total: number } }
 *   POST /api/lead/labels { interactionId, transcriptId, outcome } → 201 { id } | 409 { code }
 */

/** What the AI draft did on one wrap-up: ids and booleans only, so agreement with the hint can be measured (§2.5). */
export const wrapUpAi = z.object({
  analysisId: z.string().regex(/^ana_[A-Za-z0-9]{16}$/).nullable(),
  /** The suggestion was on screen before the save. */
  hintShown: z.boolean(),
  /** The saved outcome is the suggestion, chosen through it ("Use AI suggestion", or a pre-fill the agent kept). */
  hintAccepted: z.boolean(),
  /** "Insert summary" put the summary in the note. */
  summaryInserted: z.boolean(),
}).strict();
export type WrapUpAi = z.infer<typeof wrapUpAi>;

export interface DraftHint { outcome: string; label: string; confidence: number }

export type WrapupDraft =
  /** No draft is coming for this call (AI off, not recorded, kept from AI, failed) — the wrap-up shows nothing. */
  | { state: "none" }
  /** Coming: the recording, its transcript or its summary is on its way. `typicalSeconds` — hang-up to draft, the median
   * of this tenant's recent calls; null until there are enough. */
  | { state: "pending"; typicalSeconds: number | null }
  | { state: "ready"; analysisId: string; summary: string[]; followUp: string | null; hint: DraftHint | null;
      /** §2.5: the hint's outcome passed the acceptance script for this set, model and prompt — wrap-up may pre-select it. */
      prefill: boolean; model: string };

export interface TranscriptLine { startMs: number; endMs: number; text: string }
export interface CallTranscript {
  segmentId: string;
  transcript: { id: string; revision: number; sttModel: string; createdAt: string;
    lanes: { channel: 1 | 2; role: "customer" | "agent"; lines: TranscriptLine[] }[];
    /** Redactions, by kind: how many numbers were removed (never what they were). */
    redactions: Record<string, number> };
  analysis: { id: string; model: string; createdAt: string; summary: string[]; followUp: string | null; flags: string[];
    hint: DraftHint | null; lowConfidenceLanguage: boolean } | null;
  /** 5e review M7: when a lead could be heard (she barged in), on the file's clock — the agent lane holds both voices then. */
  barges: { fromMs: number; toMs: number; lead: string }[];
}

export interface LabelCall {
  interactionId: string; transcriptId: string; segmentId: string; startedAt: string; durationMs: number | null;
  direction: "inbound" | "outbound"; outcomeSet: string;
  outcomes: { value: string; label: string }[];
  lanes: CallTranscript["transcript"]["lanes"];
}

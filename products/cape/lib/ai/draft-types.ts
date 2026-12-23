import { z } from "zod/v3";

/** Types and one schema only, browser-safe. */

/** What the AI draft did on one wrap-up: ids and booleans only, so agreement with the hint can be measured. */
export const wrapUpAi = z.object({
  analysisId: z.string().regex(/^ana_[A-Za-z0-9]{16}$/).nullable(),
  hintShown: z.boolean(),
  hintAccepted: z.boolean(),
  summaryInserted: z.boolean(),
}).strict();
export type WrapUpAi = z.infer<typeof wrapUpAi>;

export interface DraftHint { outcome: string; label: string; confidence: number }

export type WrapupDraft =
  | { state: "none" }
  /**
   * Coming: the recording, its transcript or its summary is on its way. `typicalSeconds`: hang-up to draft, the median
   * of this tenant's recent calls; null until there are enough.
   */
  | { state: "pending"; typicalSeconds: number | null }
  | { state: "ready"; analysisId: string; summary: string[]; followUp: string | null; hint: DraftHint | null; model: string };

interface TranscriptLine { startMs: number; endMs: number; text: string }
export interface CallTranscript {
  segmentId: string;
  transcript: { id: string; revision: number; sttModel: string; createdAt: string;
    lanes: { channel: 1 | 2; role: "customer" | "agent"; lines: TranscriptLine[] }[];
    /** Redactions, by kind: how many numbers were removed (never what they were). */
    redactions: Record<string, number> };
  analysis: { id: string; model: string; createdAt: string; summary: string[]; followUp: string | null; flags: string[];
    hint: DraftHint | null; lowConfidenceLanguage: boolean } | null;
  /** When a lead could be heard (she barged in), on the file's clock: the agent lane holds both voices then. */
  barges: { fromMs: number; toMs: number; lead: string }[];
}

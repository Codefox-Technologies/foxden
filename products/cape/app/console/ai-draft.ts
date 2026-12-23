export function noteWithSummary(note: string, summary: string[], max = 500): string {
  const head = note.trimEnd();
  let text = head;
  for (const line of summary) {
    const next = `${text}${text ? "\n" : ""}• ${line}`;
    if (next.length > max) break;
    text = next;
  }
  return text;
}

export const summaryFits = (note: string, summary: string[]): boolean => noteWithSummary(note, summary).length > note.trimEnd().length;

/** What the wrap-up keeps of the draft (ids and booleans; the summary itself is never stored in the tab). */
export interface WrapupAiState {
  analysisId: string;
  /** The suggestion this draft made, in the wrap-up's own set; null when it made none. */
  hintOutcome: string | null;
  hintShown: boolean;
  used: boolean;
  summaryInserted: boolean;
}

export function wrapupAiBody(ai: WrapupAiState, outcome: string) {
  return { analysisId: ai.analysisId, hintShown: ai.hintShown, hintAccepted: ai.used && ai.hintOutcome === outcome, summaryInserted: ai.summaryInserted };
}

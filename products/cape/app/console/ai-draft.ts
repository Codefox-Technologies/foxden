/**
 * Plan 05 A3: "Insert summary" — the AI draft's lines appended to the agent's note as bullets, whole lines only, never
 * past the note's 500 characters. Pure, so the console's bundle carries it without the panel (which is lazy).
 */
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

/** Whether "Insert summary" would add a line: false once the note leaves no room for a whole one (review 7c M-1). */
export const summaryFits = (note: string, summary: string[]): boolean => noteWithSummary(note, summary).length > note.trimEnd().length;

/** What the wrap-up keeps of the draft (ids and booleans; the summary itself is never stored in the tab). */
export interface WrapupAiState {
  analysisId: string;
  /** The suggestion this draft made, in the wrap-up's own set; null when it made none. */
  hintOutcome: string | null;
  hintShown: boolean;
  /** "Use AI suggestion" was pressed, or the §2.5 pre-fill chose it. */
  used: boolean;
  prefilled: boolean;
  summaryInserted: boolean;
}

/** The save's `ai`: accepted only when the outcome saved is the suggestion, chosen through it. */
export function wrapupAiBody(ai: WrapupAiState, outcome: string) {
  return { analysisId: ai.analysisId, hintShown: ai.hintShown, hintAccepted: ai.used && ai.hintOutcome === outcome, summaryInserted: ai.summaryInserted };
}

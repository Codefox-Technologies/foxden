/**
 * Read model for the admin jobs view (spec §9). A job payload is arbitrary
 * jsonb, so the table shows the few keys an operator reads a row by — and
 * for a suppressed test-mode email (spec §8) this summary IS the promised
 * dashboard preview: the type, the address it was meant for, the document.
 */

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The document a job is about; webhook.deliver nests the event body one level down. */
export function jobDocumentId(payload: Record<string, unknown>): string {
  const nested = (payload.payload ?? {}) as Record<string, unknown>;
  return str(payload.documentId) || str(nested.documentId);
}

/** Compact one-line summary of a job payload; empty for a sweep tick. The document reads by its title when known, never its id. */
export function jobSummary(payload: Record<string, unknown>, documentTitle?: string): string {
  // The email type and event key are stored enums; they stay out of the words a person reads.
  return [
    str(payload.to),
    documentTitle ?? "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Cut to `max` characters, marking the cut; the full text rides a title. */
export function truncate(text: string | null, max: number): string {
  if (!text) return "";
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

import {
  EXTRACT_MAX_INPUT_BYTES,
  extractDocumentText as extractShared,
  type ExtractError,
} from "@codefox/shared/files/extract";

/**
 * Pampas' read of a reference document: the suite's extractor
 * (`@codefox/shared/files/extract`), capped for a prompt.
 *
 * The extractor moved to packages/shared when Fennec's client
 * documents became its second user, and the cap moved with the decision to
 * the caller. Fennec keeps a document whole; Pampas reads it into a form
 * generation prompt, so it keeps its 60,000 characters and its shape exactly
 * as before.
 */
export const EXTRACT_MAX_CHARS = 60_000;
export { EXTRACT_MAX_INPUT_BYTES };
export type { ExtractError };

export interface ExtractedDocument {
  text: string;
  kind: "text" | "pdf" | "docx";
  truncated: boolean;
}

/** Extracts prompt-safe plain text based only on the bytes' sniffed type. */
export async function extractDocumentText(input: string | Uint8Array): Promise<ExtractedDocument | ExtractError> {
  const extracted = await extractShared(input, { maxChars: EXTRACT_MAX_CHARS });
  if ("error" in extracted) return extracted;
  const { text, kind, truncated } = extracted;
  return { text, kind, truncated };
}

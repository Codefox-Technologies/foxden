import { readDocument, type ReadPart } from "@codefox/shared/files/read-document.ts";

/** The reader puts a marker where a credential value was, so a document's passwords never reach the prompt. */
export const EXTRACT_MAX_CHARS = 60_000;
export const EXTRACT_MAX_INPUT_BYTES = 10 * 1024 * 1024;
/** A person is waiting on the form. */
const READ_TIMEOUT_MS = 20_000;

export interface ExtractError {
  error: "document_too_large";
}

interface ExtractedDocument {
  text: string;
  kind: ReadPart["kind"];
  truncated: boolean;
}

/** Prompt-safe plain text, read by the bytes' sniffed type. Throws for a document that cannot be read. */
export async function extractDocumentText(input: Uint8Array): Promise<ExtractedDocument | ExtractError> {
  const read = await readDocument({ bytes: input }, { maxInputBytes: EXTRACT_MAX_INPUT_BYTES, maxChars: EXTRACT_MAX_CHARS, timeoutMs: READ_TIMEOUT_MS });
  if ("error" in read) {
    if (read.error === "document_too_large") return { error: read.error };
    throw new Error(`the document could not be read: ${read.reason}${read.detail ? ` (${read.detail})` : ""}`);
  }
  const { text, kind, truncated } = read.file!;
  return { text, kind, truncated };
}

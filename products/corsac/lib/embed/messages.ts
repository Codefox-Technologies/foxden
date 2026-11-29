import { normalizeOrigin } from "./origins";

/**
 * The postMessage contract between the embedded ceremony and the host page.
 * Ids only: no names, emails, field values or error text.
 */
export const EMBED_EVENT_TYPES = [
  "corsac:ready",
  "corsac:signed",
  "corsac:declined",
  "corsac:error",
] as const;
export type EmbedEventType = (typeof EMBED_EVENT_TYPES)[number];

export interface EmbedMessage {
  source: "corsac";
  version: 1;
  type: EmbedEventType;
  documentId: string;
  recipientId: string;
  /** `corsac:error` only: a short machine code, never a message. */
  code?: string;
}

export function buildEmbedMessage(
  type: EmbedEventType,
  ids: { documentId: string; recipientId: string },
  code?: string,
): EmbedMessage {
  return {
    source: "corsac",
    version: 1,
    type,
    documentId: ids.documentId,
    recipientId: ids.recipientId,
    ...(type === "corsac:error" ? { code: code ?? "unknown" } : {}),
  };
}

/**
 * Post to the parent window, addressed to one origin. Never `*`: a target that
 * is not a normalised origin sends nothing, so a bug upstream cannot turn this
 * into a broadcast to whichever page happens to be framing us.
 */
export function postToHost(
  parent: { postMessage(message: unknown, targetOrigin: string): void } | null | undefined,
  targetOrigin: string | null | undefined,
  message: EmbedMessage,
): boolean {
  if (!parent || !targetOrigin) return false;
  const origin = normalizeOrigin(targetOrigin);
  if (!origin) return false;
  parent.postMessage(message, origin);
  return true;
}

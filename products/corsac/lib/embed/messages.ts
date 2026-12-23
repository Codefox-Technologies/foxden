import { normalizeOrigin } from "./origins";

/** The postMessage contract with the host page. Ids only: no names, emails, field values or error text. */
const EMBED_EVENT_TYPES = [
  "corsac:ready",
  "corsac:signed",
  "corsac:declined",
  "corsac:error",
] as const;
export type EmbedEventType = (typeof EMBED_EVENT_TYPES)[number];

interface EmbedMessage {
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
 * Addressed to one origin, never `*`: a target that is not a normalised origin sends nothing, so a bug
 * upstream cannot broadcast to whichever page is framing us.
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

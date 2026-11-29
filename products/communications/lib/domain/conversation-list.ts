import { AppError } from "@/lib/errors";

// The list's three orderings. "waiting" puts the longest-unanswered visitor
// first; conversations nobody is waiting on sort after every waiting one.
export const CONVERSATION_SORTS = ["updated", "waiting", "created"] as const;
export type ConversationSort = (typeof CONVERSATION_SORTS)[number];

// How a conversation reached us. Careful with the word: this product calls an
// *inbox* a chat channel — that is what the Channels screen manages and what
// the list's "Channel" filter narrows. This is the medium the visitor used,
// which the Overview calls "where it arrives from". A conversation carries no
// medium of its own; the contact's identity in that inbox does
// (`channel_identities`), and a row seeded without one is a web chat.
export const CONVERSATION_CHANNELS = ["web", "whatsapp"] as const;
export type ConversationChannel = (typeof CONVERSATION_CHANNELS)[number];

export const UPDATED_WITHIN = ["24h", "3d", "7d"] as const;
export type UpdatedWithin = (typeof UPDATED_WITHIN)[number];

const INTERVALS: Record<UpdatedWithin, string> = { "24h": "24 hours", "3d": "3 days", "7d": "7 days" };

export function updatedWithinInterval(value: UpdatedWithin): string {
  return INTERVALS[value];
}

// "Waiting longer than": an unresolved conversation whose visitor has gone
// unanswered for at least this long.
export const WAITING_OVER = ["1h", "4h", "24h"] as const;
export type WaitingOver = (typeof WAITING_OVER)[number];

const WAIT_INTERVALS: Record<WaitingOver, string> = { "1h": "1 hour", "4h": "4 hours", "24h": "24 hours" };

export function waitingOverInterval(value: WaitingOver): string {
  return WAIT_INTERVALS[value];
}

// A list cursor names the sort it came from, so a page boundary taken under one
// ordering is refused under another instead of silently skipping rows. `key` is
// the row's sort value as Postgres printed it (microseconds kept), or
// "infinity" for a conversation with no waiting visitor under "waiting".
// Not the suite's `{ k, id }` cursor (`@codefox/shared/list/cursor`, which
// `lib/domain/projection.ts` does use): the third field and the "infinity"
// sentinel are not positions that shape can hold, and dropping either would
// lose the refusal above.
type ListCursor = { sort: ConversationSort; key: string; id: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function encodeListCursor(cursor: ListCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeListCursor(value: string, sort: ConversationSort): { key: string; id: string } {
  try {
    const decoded = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<ListCursor>;
    if (
      decoded.sort !== sort
      || typeof decoded.id !== "string" || !UUID.test(decoded.id)
      || typeof decoded.key !== "string"
      || (Number.isNaN(Date.parse(decoded.key)) && !(sort === "waiting" && decoded.key === "infinity"))
    ) throw new Error();
    return { key: decoded.key, id: decoded.id };
  } catch {
    throw new AppError("invalid_cursor", 400, "The pagination cursor is invalid.");
  }
}

import { decodeCursor as decodeSuiteCursor, encodeCursor as encodeSuiteCursor } from "@codefox/shared/list/cursor.ts";
import { AppError } from "@/lib/errors";
import type { MessageProjectionRow, MessageView } from "./types";

/**
 * Message-page cursors: the suite's `{ k, id }` keyset cursor
 * (`@codefox/shared/list/cursor`) under this product's column name. The
 * keyset value is `created_at::text` — Postgres' own rendering, microseconds
 * kept, because a millisecond-truncated boundary re-serves its own row.
 *
 * Two things stay here: message ids are UUIDs, so an id that is not one is a
 * position no row can occupy; and Culpeo's routes signal failure by throwing,
 * so the shared "invalid" sentinel becomes an AppError the error envelope
 * already knows.
 */
type Cursor = { createdAt: string; id: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function encodeCursor(row: Cursor): string {
  return encodeSuiteCursor({ k: row.createdAt, id: row.id });
}

export function decodeCursor(value: string): Cursor {
  const decoded = decodeSuiteCursor(value);
  if (decoded !== null && decoded !== "invalid" && decoded.k !== null && UUID.test(decoded.id)) {
    return { createdAt: decoded.k, id: decoded.id };
  }
  // Cursors minted before this moved onto the suite's spelled the keyset
  // `createdAt`. A visitor holding one mid-scroll across the deploy should get
  // their next page, not a 400. Read-only; nothing mints this shape any more.
  const legacy = readLegacyCursor(value);
  if (legacy) return legacy;
  throw new AppError("invalid_cursor", 400, "The pagination cursor is invalid.");
}

function readLegacyCursor(value: string): Cursor | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (parsed === null || typeof parsed !== "object") return null;
    const { createdAt, id } = parsed as { createdAt?: unknown; id?: unknown };
    if (typeof createdAt !== "string" || typeof id !== "string" || !UUID.test(id)) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

/**
 * The name a visitor sees on a team reply, in the widget, on the hosted chat page and in reply emails. A person
 * Admin holds no display name for is stored under their email (`provisionCodefoxUser`), and an address is not a
 * name to show a customer, nor is its local part, which is often the person's own name spelled out. So any
 * stored name that is an address, or blank, reads as the team. Staff screens keep the stored name.
 */
export const VISITOR_TEAM_NAME = "Support team";
export function visitorAuthorName(name: string): string {
  return !name.trim() || name.includes("@") ? VISITOR_TEAM_NAME : name;
}

export function projectMessagePage(
  rows: MessageProjectionRow[],
  audience: "staff" | "visitor",
  limit: number,
): { messages: MessageView[]; olderCursor: string | null } {
  const visible = audience === "visitor" ? rows.filter((row) => row.kind !== "note") : rows;
  const page = visible.slice(0, limit);
  const boundary = page[page.length - 1];
  const olderCursor = visible.length > limit && boundary
    ? encodeCursor({ createdAt: boundary.cursorCreatedAt, id: boundary.id })
    : null;
  const messages = [...page].reverse().map(({ id, kind, body, authorName, agentAuthored, createdAt, aiRunId, source, attachments }) => (
    audience === "staff"
      ? { id, kind, body, authorName, agentAuthored, createdAt, aiRunId, source: source ?? "culpeo", attachments }
      : { id, kind, body, authorName: kind === "outgoing" ? visitorAuthorName(authorName) : authorName, agentAuthored, createdAt, attachments }
  ));
  return { messages, olderCursor };
}

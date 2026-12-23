import {
  decodeCursor as decodeSharedCursor,
  encodeCursor as encodeSharedCursor,
  pageParams as sharedPageParams,
  type CursorPosition,
} from "@codefox/shared/list/cursor.ts";

/** Corsac keysets on `created_at`, which is NOT NULL, so a null `k` decodes as "invalid", not as a NULL keyset. */
export function encodeCursor(row: { createdAt: Date; id: string }): string {
  return encodeSharedCursor({ k: row.createdAt, id: row.id });
}

function toCreatedAt(
  pos: CursorPosition | null | "invalid",
): { createdAt: string; id: string } | null | "invalid" {
  if (pos === null || pos === "invalid") return pos;
  if (pos.k === null) return "invalid";
  return { createdAt: pos.k, id: pos.id };
}

/**
 * Older cursors spell the keyset `createdAt`, not `k`, and a client may still hold one. Nothing mints this
 * shape any more.
 */
function decodeLegacyCursor(raw: string): { createdAt: string; id: string } | "invalid" {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (parsed === null || typeof parsed !== "object") return "invalid";
    const { createdAt, id } = parsed as { createdAt?: unknown; id?: unknown };
    if (typeof id !== "string" || typeof createdAt !== "string") return "invalid";
    if (Number.isNaN(Date.parse(createdAt))) return "invalid";
    return { createdAt, id };
  } catch {
    return "invalid";
  }
}

/** null: no cursor. "invalid": the caller answers 400. */
export function decodeCursor(raw: string | null): { createdAt: string; id: string } | null | "invalid" {
  const decoded = toCreatedAt(decodeSharedCursor(raw));
  if (decoded !== "invalid" || raw === null) return decoded;
  return decodeLegacyCursor(raw);
}

/** Default 25, clamped to [1, 100]. */
export function pageParams(url: URL): { limit: number; cursor: ReturnType<typeof decodeCursor> } {
  // The limit only: the cursor goes through this module's own decode, which also reads older cursors.
  const { limit } = sharedPageParams(url);
  return { limit, cursor: decodeCursor(url.searchParams.get("cursor")) };
}

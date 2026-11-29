import {
  decodeCursor as decodeSharedCursor,
  encodeCursor as encodeSharedCursor,
  pageParams as sharedPageParams,
  type CursorPosition,
} from "@codefox/shared/list/cursor.ts";

/**
 * Corsac's keyset cursors: the shared `{ k, id }` cursor
 * (`@codefox/shared/list/cursor`) under this product's column name. Corsac
 * keysets on `created_at`, which is NOT NULL, so a null `k` is a position no
 * row can occupy — it decodes as "invalid" rather than as a NULL keyset.
 */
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
 * Cursors issued before this product moved onto the shared one spelled the
 * keyset `createdAt`, not `k`. They are opaque and the docs say so, which is
 * exactly why a client may be holding one — mid-pagination across the deploy,
 * or persisted between runs — and a 400 on the next page is a worse answer
 * than reading the key it was minted with.
 *
 * Read-only and one-directional: nothing mints this shape any more, so this
 * can go once no live client can still be carrying one.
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

/** null → no cursor; undecodable/misshapen input → "invalid" (caller 400s). */
export function decodeCursor(raw: string | null): { createdAt: string; id: string } | null | "invalid" {
  const decoded = toCreatedAt(decodeSharedCursor(raw));
  if (decoded !== "invalid" || raw === null) return decoded;
  return decodeLegacyCursor(raw);
}

/** Reads ?limit= (default 25, clamped to [1, 100]) and ?cursor= from a request URL. */
export function pageParams(url: URL): { limit: number; cursor: ReturnType<typeof decodeCursor> } {
  // The limit only: the cursor goes back through this module's own decode, so
  // the routes — which all read pageParams, not decodeCursor — get the legacy
  // reading too.
  const { limit } = sharedPageParams(url);
  return { limit, cursor: decodeCursor(url.searchParams.get("cursor")) };
}

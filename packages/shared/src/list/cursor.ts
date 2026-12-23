/**
 * Keyset cursors: base64url JSON of `{ k, id }`, the position of the last row seen. `k` is the ISO of the keyset
 * column, nullable so a NULL row is still a position under `DESC NULLS LAST`.
 */

/** `k` is an ISO date string, or null. */
export type CursorPosition = { k: string | null; id: string };

/**
 * Pass `k` as a string when the keyset compares text (`created_at::text`): a `Date` would cut its microseconds and
 * serve the boundary row again. A string is written unchanged; a `Date` as ISO.
 */
export function encodeCursor(row: { k: Date | string | null; id: string }): string {
  return Buffer.from(
    JSON.stringify({ k: typeof row.k === "string" || row.k === null ? row.k : row.k.toISOString(), id: row.id }),
  ).toString("base64url");
}

/** null → no cursor; undecodable/misshapen input → "invalid" (caller 400s). */
export function decodeCursor(raw: string | null): CursorPosition | null | "invalid" {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (parsed === null || typeof parsed !== "object") return "invalid";
    const { k, id } = parsed as { k?: unknown; id?: unknown };
    if (typeof id !== "string") return "invalid";
    if (k !== null && (typeof k !== "string" || Number.isNaN(Date.parse(k)))) return "invalid";
    return { k, id };
  } catch {
    return "invalid";
  }
}

/** Reads ?limit= (default 25, clamped to [1, 100]) and ?cursor= from a request URL. */
export function pageParams(url: URL): { limit: number; cursor: CursorPosition | null | "invalid" } {
  const raw = url.searchParams.get("limit");
  const n = raw === null ? NaN : Number(raw);
  const limit = Number.isFinite(n) ? Math.min(100, Math.max(1, Math.trunc(n))) : 25;
  return { limit, cursor: decodeCursor(url.searchParams.get("cursor")) };
}

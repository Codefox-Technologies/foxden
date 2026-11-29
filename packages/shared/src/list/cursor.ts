/**
 * Keyset cursors and page parameters for list endpoints: base64url JSON of
 * `{ k, id }` — the (keyset column, id) position of the last row seen.
 *
 * `k` is the ISO of the keyset column (Corsac: created_at; Pampas:
 * submitted_at for responses, created_at for forms and deliveries), nullable
 * so a `(NULL submitted_at)` row can still be a cursor position under
 * `DESC NULLS LAST`. A product whose keyset column is NOT NULL narrows that in
 * its own wrapper — see `products/corsac/lib/api/pagination.ts`.
 *
 * Written twice before this (Corsac and Pampas, the Pampas copy headed
 * "Ported from Corsac"); the nullable shape is the strict generalisation.
 */

/** A decoded cursor position. `k` is an ISO date string, or null. */
export type CursorPosition = { k: string | null; id: string };

/**
 * `k` may also arrive as a string already in the form the keyset comparison
 * uses — Culpeo keysets on `created_at::text`, whose microseconds a `Date`
 * would truncate to milliseconds and so re-serve the boundary row. A string is
 * written through unchanged; a `Date` is serialised as ISO, as before.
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

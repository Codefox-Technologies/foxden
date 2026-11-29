/**
 * A list page's URL state, read and written as plain strings.
 *
 * Every server-rendered list in the suite reads its filters out of
 * `searchParams` and links back to itself with some of them changed. Fennec
 * spelled the read fifteen times as
 *
 *     typeof params.owner === "string" && params.owner ? params.owner : undefined
 *
 * and built seven export links as `path${qs.toString() ? `?${qs}` : ""}` after
 * a ladder of `if (x) qs.set(...)`. Corsac's jobs filter and Pampas' activity
 * and responses filters did the enum half the same way by hand. None of it is
 * hard, which is exactly why it drifted: some copies trimmed, some accepted an
 * array, some let an unknown enum through to the query.
 *
 * Deliberately not here: sorting and paging. Fennec pages by OFFSET under
 * sortable headings; Corsac, Pampas and Culpeo page by keyset cursor
 * (`./cursor.ts`) and have no sortable headings, so a shared pager would have
 * one consumer. Communications' conversation list keeps its own `list-view.ts`
 * too: its state is client-side, rewritten on every keystroke, and omits
 * defaults per field rather than per value.
 */

/** A present, non-empty single value; anything else (absent, empty, repeated) is no filter. */
export function textParam(raw: unknown): string | undefined {
  return typeof raw === "string" && raw ? raw : undefined;
}

/**
 * A value from a closed set, or the fallback. An unknown value is not an
 * error page — it is simply no filter — and it never reaches a query.
 */
export function enumParam<T extends string>(raw: unknown, allowed: readonly T[]): T | undefined;
export function enumParam<T extends string, F>(raw: unknown, allowed: readonly T[], fallback: F): T | F;
export function enumParam<T extends string, F>(
  raw: unknown,
  allowed: readonly T[],
  fallback?: F,
): T | F | undefined {
  return typeof raw === "string" && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

/**
 * `path` with the given params, in the given order, skipping every empty one —
 * and the bare path when none are left, so an unfiltered list links to `/leads`
 * rather than `/leads?`.
 */
export function hrefWith(
  path: string,
  params: Record<string, string | number | null | undefined | false>,
): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== false && value !== "") qs.set(key, String(value));
  }
  const query = qs.toString();
  return query ? `${path}?${query}` : path;
}

/**
 * A page size from a query string or a tool argument: a positive whole number,
 * at most `max`, else `fallback`. Written four times before this (Arctic's
 * search twice, Admin's two feed routes), each a little differently about a
 * fraction or trailing junk; the one answer is that anything not a plain
 * positive number is the default, a fraction is truncated, and nothing exceeds
 * the cap.
 */
export function clampLimit(raw: unknown, options: { fallback: number; max: number }): number {
  if (raw === null || raw === undefined || raw === "") return options.fallback;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(n) || n < 1) return options.fallback;
  return Math.min(Math.trunc(n), options.max);
}

/**
 * OFFSET paging for the few lists that page that way: `page` is 1-based and
 * anything that is not a positive whole number is page 1. The offset is what
 * the query skips.
 */
export function offsetPage(
  rawPage: unknown,
  rawLimit: unknown,
  options: { fallback: number; max: number },
): { page: number; limit: number; offset: number } {
  const limit = clampLimit(rawLimit, options);
  const page = clampLimit(rawPage, { fallback: 1, max: Number.MAX_SAFE_INTEGER });
  return { page, limit, offset: (page - 1) * limit };
}

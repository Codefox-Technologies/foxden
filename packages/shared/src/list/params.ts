/** A list page's URL state as plain strings. Sorting and paging are not here: keyset cursors are `./cursor.ts`. */

/** A present, non-empty single value; anything else (absent, empty, repeated) is no filter. */
export function textParam(raw: unknown): string | undefined {
  return typeof raw === "string" && raw ? raw : undefined;
}

/** An unknown value is no filter, and never reaches a query. */
export function enumParam<T extends string>(raw: unknown, allowed: readonly T[]): T | undefined;
export function enumParam<T extends string, F>(raw: unknown, allowed: readonly T[], fallback: F): T | F;
export function enumParam<T extends string, F>(
  raw: unknown,
  allowed: readonly T[],
  fallback?: F,
): T | F | undefined {
  return typeof raw === "string" && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

/** Skips every empty param. The bare path when none are left: `/leads`, not `/leads?`. */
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

/** A positive whole number, at most `max`, else `fallback`. A fraction is truncated. */
export function clampLimit(raw: unknown, options: { fallback: number; max: number }): number {
  if (raw === null || raw === undefined || raw === "") return options.fallback;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(n) || n < 1) return options.fallback;
  return Math.min(Math.trunc(n), options.max);
}


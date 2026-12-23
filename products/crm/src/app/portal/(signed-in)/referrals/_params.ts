/**
 * Spelled here rather than imported: the shared package's name is the vendor's, and it must never appear
 * in this tree. Same semantics as the shared pair: a present non-empty single value is a filter; absent,
 * empty or repeated is not.
 */
type Raw = string | string[] | undefined;

export function text(raw: Raw): string | undefined {
  return typeof raw === "string" && raw ? raw : undefined;
}

export function oneOf<T extends string>(raw: Raw, allowed: readonly T[]): T | undefined;
export function oneOf<T extends string, F>(raw: Raw, allowed: readonly T[], fallback: F): T | F;
export function oneOf<T extends string, F>(
  raw: Raw,
  allowed: readonly T[],
  fallback?: F,
): T | F | undefined {
  // An unknown value is simply no filter.
  return typeof raw === "string" && (allowed as readonly string[]).includes(raw)
    ? (raw as T)
    : fallback;
}

/** Skips every empty param, and bare when none are left. */
export function hrefWith(path: string, params: Record<string, string | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  const qs = query.toString();
  return qs ? `${path}?${qs}` : path;
}

/**
 * The list's URL reads, spelled here rather than imported.
 *
 * The rest of the product takes these from the suite's shared list helpers. The
 * portal cannot: that package's name is the vendor's, and it must never
 * appear in this tree: a partner arriving from an email has never
 * heard of us, and the one surface they see must not say so, down to an import
 * specifier somebody pastes into a stack trace.
 *
 * Same semantics as the shared pair, deliberately: a present non-empty single
 * value is a filter, and anything else — absent, empty, repeated — is not.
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
  // An unknown value is not an error page — it is simply no filter.
  return typeof raw === "string" && (allowed as readonly string[]).includes(raw)
    ? (raw as T)
    : fallback;
}

/** The path with these params, skipping every empty one, and bare when none are left. */
export function hrefWith(path: string, params: Record<string, string | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  const qs = query.toString();
  return qs ? `${path}?${qs}` : path;
}

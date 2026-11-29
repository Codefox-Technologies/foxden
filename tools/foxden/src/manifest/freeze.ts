/**
 * Deep-freeze, for the memoised manifest and catalog values.
 * Memoising `loadManifest`/`catalog` means every caller shares one object, so a
 * stray write reaches the next command in the process: the kind of action at a
 * distance that surfaces as a test-order-dependent failure weeks later.
 * Freeze rather than clone-per-call: a `structuredClone` per call is the same
 * allocation the memo exists to remove; the values genuinely are constants
 * (manifest text inlined by `bun build --compile`, plus a generated brand
 * table); and freeze fails loudly: ES modules are strict mode, so a write
 * throws at the offending line instead of corrupting a later read.
 * The type is unchanged on purpose (`Manifest` in, `Manifest` out) so no
 * caller's signature moves; `tests/unit/manifest-memo.test.ts` pins it.
 */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.getOwnPropertyNames(value)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

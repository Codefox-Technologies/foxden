/**
 * Form-field reading every driver's intake shares (moved from the Twilio
 * driver in slice 1; `lib/driver/twilio/fields.ts` re-exports them). A field
 * that repeats is ambiguous, never "the first one wins": the signature covers
 * the set of values, not a choice between them (OB-6 / 9L A3).
 */
export function scalar(p: URLSearchParams, name: string): string | null {
  const values = p.getAll(name);
  if (values.length > 1) throw new Error(`ambiguous_${name}`);
  return values[0] || null;
}
export function sequence(value: string | null): number | null {
  if (value === null) return null;
  if (!/^(0|[1-9]\d*)$/.test(value) || Number(value) > 2147483647) throw new Error("invalid_sequence");
  return Number(value);
}
/** A provider timestamp field, or null when absent; a present, unparseable one throws. */
export function providerTime(p: URLSearchParams, name: string): Date | null {
  const stamp = scalar(p, name);
  const time = stamp === null ? null : new Date(stamp);
  if (time && !Number.isFinite(time.getTime())) throw new Error("invalid_provider_time");
  return time;
}
/** A caller-chosen label usable as an identity term: bounded and NUL-free (see `twilio/dedupe.ts`). */
export function usableLabel(label: string | null): boolean {
  return label === null || (label.length <= 128 && !label.includes("\0"));
}

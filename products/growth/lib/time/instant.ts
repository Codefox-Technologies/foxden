/**
 * A moment a caller read earlier and sends back, compared with the row's now: the conflict check. Milliseconds are
 * what a read gives, so milliseconds are compared. The check that matters runs again under the row's lock, in the
 * function that saves.
 */
export function instantOf(raw: unknown): Date | null {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const at = new Date(raw.trim());
  return Number.isNaN(at.getTime()) ? null : at;
}

export const sameInstant = (raw: unknown, at: Date): boolean => instantOf(raw)?.getTime() === at.getTime();

export const gaveInstant = (raw: unknown): boolean => raw !== undefined && raw !== null && raw !== "";

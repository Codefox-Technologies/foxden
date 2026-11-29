/**
 * Stable "join slot" key for a calendar-sourced meeting: one bot per
 * (org, link, start-bucket). The start is floored to a fixed 120s bucket so two
 * sync ticks — or two app instances — racing the same call collapse to the SAME
 * key and dedup at the DB via a partial unique index, while next week's recurring
 * instance (a different bucket) is NOT suppressed.
 *
 * Pure (NO server-only imports) so the derivation is unit-testable and shared
 * by the DB write path (lib/db.ts) and, on the SQL side, the partial unique
 * index in lib/schema.pg.sql. Keep them in lockstep: the bucket divisor
 * here (120s) is the SAME window as the partial unique index guarantees.
 */

/** Seconds per start bucket. MUST match the window in lib/schema.pg.sql. */
export const JOIN_SLOT_BUCKET_SEC = 120;

export function calendarJoinSlot(orgId: string, meetingUrl: string, startIso: string): string {
  const bucket = Math.floor(Date.parse(startIso) / 1000 / JOIN_SLOT_BUCKET_SEC);
  return `${orgId}:${meetingUrl}:${bucket}`;
}

/**
 * One bot per (org, link, start bucket): two ticks racing the same call get the same key, and next week's
 * instance another. The partial unique index in lib/schema.pg.sql enforces it.
 */

/** Must match the window in lib/schema.pg.sql. */
const JOIN_SLOT_BUCKET_SEC = 120;

export function calendarJoinSlot(orgId: string, meetingUrl: string, startIso: string): string {
  const bucket = Math.floor(Date.parse(startIso) / 1000 / JOIN_SLOT_BUCKET_SEC);
  return `${orgId}:${meetingUrl}:${bucket}`;
}

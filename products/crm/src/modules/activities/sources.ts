/**
 * The `payload.source` values each sync writes, for every provider. Read a source through these, never a
 * literal: a place that names only Gmail counts a Microsoft 365 team's mail as nothing.
 */

export const MAIL_SYNC_SOURCES = ["gmail-sync", "outlook-sync"] as const;
const MAIL_IMPORT_SOURCES = ["gmail-import", "outlook-import"] as const;
export const MAIL_SOURCES = [...MAIL_SYNC_SOURCES, ...MAIL_IMPORT_SOURCES] as const;
export const CALENDAR_SYNC_SOURCES = ["gcal-sync", "outlook-cal-sync"] as const;

/** A meeting a customer booked through Arctic, from the moment they book (`integrations/arctic/booking.ts`). */
export const ARCTIC_BOOKING_SOURCE = "arctic-booking";
/** These say a meeting was planned, never that it happened. */
export const PLANNED_MEETING_SOURCES = [...CALENDAR_SYNC_SOURCES, ARCTIC_BOOKING_SOURCE] as const;

/**
 * A SQL `IN (...)` body. Only the constants above may reach it: the quoting is not safe for anything a
 * person typed.
 */
export function sqlList(values: readonly string[]): string {
  return values.map((v) => `'${v.replace(/'/g, "''")}'`).join(", ");
}

export function isMailSource(source: unknown): boolean {
  return typeof source === "string" && (MAIL_SOURCES as readonly string[]).includes(source);
}

export function isMailImport(source: unknown): boolean {
  return typeof source === "string" && (MAIL_IMPORT_SOURCES as readonly string[]).includes(source);
}

export function isMailSync(source: unknown): boolean {
  return typeof source === "string" && (MAIL_SYNC_SOURCES as readonly string[]).includes(source);
}

/**
 * The `payload.source` values a mailbox or calendar sync writes on a timeline
 * activity, one list per kind, for every provider Fennec reads.
 *
 * Reports, outreach counts, stage history and the timeline used to name
 * `'gmail-sync'` and `'gcal-sync'` by hand in ten places. With Outlook beside
 * Gmail, a place that forgot the second provider would count a Microsoft 365
 * team's mail as nothing, so the sets live here and every reader asks them.
 */

/** Mail the background sync wrote. */
export const MAIL_SYNC_SOURCES = ["gmail-sync", "outlook-sync"] as const;
/** Mail a rep imported by hand from the record panel. */
export const MAIL_IMPORT_SOURCES = ["gmail-import", "outlook-import"] as const;
/** Every synced or imported mail note. */
export const MAIL_SOURCES = [...MAIL_SYNC_SOURCES, ...MAIL_IMPORT_SOURCES] as const;
/** Meeting stubs a calendar sync wrote. */
export const CALENDAR_SYNC_SOURCES = ["gcal-sync", "outlook-cal-sync"] as const;

/**
 * A list above as a SQL `IN (...)` body. Only these constants ever reach it, so
 * the literal quoting is safe; it is never called with anything a person typed.
 */
export function sqlList(values: readonly string[]): string {
  return values.map((v) => `'${v.replace(/'/g, "''")}'`).join(", ");
}

/** True for a mail note a sync or an import wrote, from any provider. */
export function isMailSource(source: unknown): boolean {
  return typeof source === "string" && (MAIL_SOURCES as readonly string[]).includes(source);
}

/** True for a hand import, from any provider. */
export function isMailImport(source: unknown): boolean {
  return typeof source === "string" && (MAIL_IMPORT_SOURCES as readonly string[]).includes(source);
}

/** True for mail the background sync wrote, from any provider. */
export function isMailSync(source: unknown): boolean {
  return typeof source === "string" && (MAIL_SYNC_SOURCES as readonly string[]).includes(source);
}

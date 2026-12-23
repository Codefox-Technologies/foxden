/**
 * The day a room closes, in the organisation's own time zone (Settings, Company; lib/notifications/defaults.ts): a
 * room set to close "on the 30th" is open all of the 30th where the organisation is. The stored moment is what closes
 * it, so changing the zone moves no room.
 */
import { formatDate } from "@codefox/shared/format";
import { zoneWallClock, zoneWallToUtc } from "@codefox/shared/time/zone.ts";
import type { DbOrTx } from "@/lib/db/client";
import { organisationDefaults } from "@/lib/notifications/defaults";

export const closingZone = async (db: DbOrTx, organisationId: string): Promise<string> => (await organisationDefaults(db, organisationId)).timeZone;

/** The last moment of `day` (YYYY-MM-DD) in `zone`. */
export function endOfDay(day: string, zone: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(zoneWallToUtc(zone, Date.UTC(y!, m! - 1, d! + 1)) - 1);
}

/** The day a room closes on, YYYY-MM-DD. Days used to end in UTC: a moment that is one of those is still the day that was chosen. */
export function closingDay(at: Date, zone: string): string {
  const utc = at.toISOString();
  return utc.endsWith("T23:59:59.999Z") ? utc.slice(0, 10) : new Date(zoneWallClock(zone, at.getTime())).toISOString().slice(0, 10);
}

/** That day as a person reads it: "30 Dec 2026". */
export const closingDayWords = (at: Date, zone: string): string => formatDate(closingDay(at, zone), { timeZone: "UTC" });

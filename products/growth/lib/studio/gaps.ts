import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { posts, postSeries } from "@/lib/db/schema";
import { seriesGaps, type SeriesGapDay } from "@/lib/social/series-gaps";
import { seriesWeeks } from "@/lib/social/series";
import { suggestTime } from "@/lib/social/suggest-time";
import { wallTimeToUtc, zoneDate } from "@/lib/time/zones";

const ymd = (z: { year: number; month: number; day: number }) => `${z.year}-${String(z.month).padStart(2, "0")}-${String(z.day).padStart(2, "0")}`;
const hhmm = (z: { hour: number; minute: number }) => `${String(z.hour).padStart(2, "0")}:${String(z.minute).padStart(2, "0")}`;
const addDays = (day: string, n: number) => new Date(new Date(`${day}T12:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);

export const dayIn = (at: Date, zone: string) => ymd(zoneDate(at, zone));

export async function seriesGapDays(dbx: DbOrTx, seriesId: string, zone: string, now: Date = new Date(), days = 56): Promise<SeriesGapDay[]> {
  return (await seriesGapDaysOf(dbx, [seriesId], zone, now, days)).get(seriesId) ?? [];
}

export async function seriesGapDaysOf(dbx: DbOrTx, seriesIds: readonly string[], zone: string, now: Date = new Date(), days = 56): Promise<Map<string, SeriesGapDay[]>> {
  const today = dayIn(now, zone);
  const shown = Array.from({ length: days }, (_, i) => addDays(today, i));
  return new Map((await seriesWeeks(dbx, seriesIds)).map((weeks) => [weeks.id, seriesGaps([weeks], shown, today, () => weeks.dated.map((iso) => dayIn(new Date(iso), zone)))]));
}

/**
 * At the series' usual time of day (its newest post's, on `zone`'s clock), else the suggested time, else 09:00. A
 * clock change between them keeps the wall time, not the gap in hours.
 */
export function gapInstant(day: string, newest: Date | null, zone: string, suggested?: string | null): Date {
  const time = newest ? hhmm(zoneDate(newest, zone)) : (suggested ?? "09:00");
  return wallTimeToUtc(day, time, zone).at;
}

export async function plannedInstant(dbx: DbOrTx, seriesId: string, day: string, zone: string, voice: { ownerId: string | null }): Promise<Date> {
  const [newest] = await dbx
    .select({ at: posts.publishAt })
    .from(posts)
    .where(and(eq(posts.seriesId, seriesId), isNotNull(posts.publishAt)))
    .orderBy(desc(posts.publishAt))
    .limit(1);
  if (newest?.at) return gapInstant(day, newest.at, zone);
  let time: string | null = null;
  {
    const recent = await dbx
      .select({ at: posts.publishAt })
      .from(posts)
      .where(and(voice.ownerId ? eq(posts.ownerId, voice.ownerId) : isNull(posts.ownerId), inArray(posts.state, ["scheduled", "published", "partly_published"]), isNotNull(posts.publishAt)))
      .orderBy(desc(posts.publishAt))
      .limit(20);
    time = suggestTime(recent.map((r) => hhmm(zoneDate(r.at!, zone))), new Set(), [day], voice.ownerId ? "you" : "company")?.time ?? null;
  }
  return gapInstant(day, null, zone, time);
}

export async function seriesRow(dbx: DbOrTx, seriesId: string) {
  const [row] = await dbx.select().from(postSeries).where(eq(postSeries.id, seriesId)).limit(1);
  return row ?? null;
}

export async function weekHasPost(dbx: DbOrTx, seriesId: string, day: string, zone: string): Promise<boolean> {
  const [weeks] = await seriesWeeks(dbx, [seriesId]);
  if (!weeks) return false;
  const weekday = ((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
  const monday = addDays(day, 1 - weekday);
  const sunday = addDays(monday, 6);
  return weeks.dated.some((iso) => {
    const d = dayIn(new Date(iso), zone);
    return d >= monday && d <= sunday;
  });
}

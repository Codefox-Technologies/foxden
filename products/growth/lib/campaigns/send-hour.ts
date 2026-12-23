import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { SendWindowHours } from "@/lib/db/schema";
import { openTimes } from "./suggest";

/**
 * A person's hour is the modal UTC hour of their first opens, with no time zone, location or IP ever stored. Fewer
 * than three opens: they go at the hour the whole audience opens most. Ties go to the earlier hour, and nobody goes
 * past the window's end. Opens are "at least" figures (a mail app may open for a reader).
 */

export const MIN_OPENS = 3;
/** One season's clock: a UTC hour moves when the clocks change. */
const RECENT_DAYS = 90;
const HOUR_MS = 3_600_000;

/** The most frequent of some hours (0 to 23), ties to the earlier; null for none. */
export function modalHour(hours: readonly number[]): number | null {
  if (!hours.length) return null;
  const counts = new Array<number>(24).fill(0);
  for (const h of hours) counts[h] = (counts[h] ?? 0) + 1;
  let best = 0;
  for (let h = 1; h < 24; h++) if (counts[h]! > counts[best]!) best = h;
  return best;
}

/** The release itself while it is that hour, never past the window. */
export function sendAtFor(hour: number, start: Date, windowHours: number): Date {
  const slot = new Date(start);
  slot.setUTCMinutes(0, 0, 0);
  slot.setUTCHours(hour);
  if (slot.getTime() + HOUR_MS <= start.getTime()) slot.setUTCDate(slot.getUTCDate() + 1);
  const at = Math.max(slot.getTime(), start.getTime());
  return new Date(Math.min(at, start.getTime() + windowHours * HOUR_MS));
}

export async function audienceHour(dbx: DbOrTx): Promise<number | null> {
  const { opens } = await openTimes(dbx);
  return modalHour(opens.map((t) => new Date(t * 1000).getUTCHours()));
}

/**
 * The last 90 days' opens are read when they hold three (a summer of opens must not set a winter send), else all of
 * them.
 */
export async function personHours(dbx: DbOrTx, contactIds: readonly string[], notCampaign: string, now: Date = new Date()): Promise<Map<string, number>> {
  if (!contactIds.length) return new Map();
  const since = new Date(now.getTime() - RECENT_DAYS * 24 * HOUR_MS).toISOString();
  const rows = (await dbx.execute(sql`
    SELECT contact_id, extract(hour FROM first_opened_at AT TIME ZONE 'UTC')::int AS hour, count(*)::int AS opens,
           count(*) FILTER (WHERE first_opened_at >= ${since}::timestamptz)::int AS recent
    FROM campaign_recipients
    WHERE contact_id IN ${[...contactIds]} AND first_opened_at IS NOT NULL AND campaign_id <> ${notCampaign}
    GROUP BY contact_id, hour`)) as unknown as Array<{ contact_id: string; hour: number; opens: number; recent: number }>;
  const byPerson = new Map<string, { all: number[]; recent: number[] }>();
  for (const r of rows) {
    const hours = byPerson.get(r.contact_id) ?? { all: [], recent: [] };
    for (let i = 0; i < r.opens; i++) hours.all.push(r.hour);
    for (let i = 0; i < r.recent; i++) hours.recent.push(r.hour);
    byPerson.set(r.contact_id, hours);
  }
  const out = new Map<string, number>();
  for (const [id, { all, recent }] of byPerson) {
    const read = recent.length >= MIN_OPENS ? recent : all;
    if (read.length >= MIN_OPENS) out.set(id, modalHour(read)!);
  }
  return out;
}

export interface SendHourPlan {
  sendAt: Date;
  ownHour: boolean;
}

/** With no audience hour, a person without an hour of their own goes at the release. */
export async function planSendHours(dbx: DbOrTx, campaignId: string, contactIds: readonly string[], start: Date, windowHours: number, audience: number | null): Promise<Map<string, SendHourPlan>> {
  const own = await personHours(dbx, contactIds, campaignId, start);
  const out = new Map<string, SendHourPlan>();
  for (const id of contactIds) {
    const hour = own.get(id);
    if (hour !== undefined) out.set(id, { sendAt: sendAtFor(hour, start, windowHours), ownHour: true });
    else out.set(id, { sendAt: audience === null ? start : sendAtFor(audience, start, windowHours), ownHour: false });
  }
  return out;
}

export interface WhenItWent {
  windowHours: number;
  start: string;
  ownHour: number;
  audienceHour: number;
  hours: Array<{ at: string; own: number; audience: number }>;
}

export async function whenItWent(dbx: DbOrTx, campaignId: string, start: Date, windowHours: number): Promise<WhenItWent> {
  const rows = (await dbx.execute(sql`
    SELECT date_trunc('hour', first_attempt_at, 'UTC') AS at, count(*) FILTER (WHERE own_hour)::int AS own, count(*) FILTER (WHERE NOT own_hour)::int AS audience
    FROM campaign_recipients
    WHERE campaign_id = ${campaignId} AND send_at IS NOT NULL AND first_attempt_at IS NOT NULL
    GROUP BY 1 ORDER BY 1`)) as unknown as Array<{ at: string | Date; own: number; audience: number }>;
  const first = new Date(start);
  first.setUTCMinutes(0, 0, 0);
  const by = new Map(rows.map((r) => [new Date(r.at).getTime(), r]));
  const hours: WhenItWent["hours"] = [];
  // A shorter window's end hour holds the people clamped to it; a whole day's never does (every hour comes inside it),
  // and drawing it would name the release's hour twice.
  const count = windowHours < 24 ? windowHours + 1 : 24;
  for (let i = 0; i < count; i++) {
    const at = first.getTime() + i * HOUR_MS;
    const r = by.get(at);
    hours.push({ at: new Date(at).toISOString(), own: r?.own ?? 0, audience: r?.audience ?? 0 });
  }
  return { windowHours, start: start.toISOString(), ownHour: rows.reduce((n, r) => n + r.own, 0), audienceHour: rows.reduce((n, r) => n + r.audience, 0), hours };
}

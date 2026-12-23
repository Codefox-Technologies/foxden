/**
 * The daily digest: one mail a day at one hour for the whole install (`LIBRARY_DIGEST_HOUR` in
 * `LIBRARY_DEFAULT_TIME_ZONE`). In the first `WINDOW_MINUTES` of that hour the lane takes every person's
 * owed notices and, in the same transaction, queues one job per person, so a digest that cannot be queued
 * is not taken either. A lane off for the whole window leaves what is owed for the next day.
 * While no mail is set up the notices are still taken and dropped, so they do not pile up for the day mail
 * is switched on.
 * Time zones are `Intl`'s alone: never write an offset here.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { email as mailConfig, togetherSettings } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { connOf, inboxOn } from "./inbox";

export const DIGEST_KIND = "library.deliver.email.digest" as const;
/** The most notices one digest lists; the rest are counted, and wait in the inbox. */
const DIGEST_MAX_ENTRIES = 50;
/** How long into the digest's hour a run still takes it. The lane runs every 5 minutes, so one run falls in it. */
const WINDOW_MINUTES = 10;

export interface LocalTime {
  /** YYYY-MM-DD. */
  date: string;
  hour: number;
  minute: number;
  second: number;
}

export function localTime(at: Date, zone: string): LocalTime {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")), minute: Number(get("minute")), second: Number(get("second")) };
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

/** Asked of Intl until its reading agrees; an hour a spring change skips lands on the hour after it. */
export function zonedInstant(date: string, hour: number, zone: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const wanted = Date.UTC(y!, m! - 1, d!, hour);
  let at = wanted;
  for (let i = 0; i < 4; i++) {
    const l = localTime(new Date(at), zone);
    const [ly, lm, ld] = l.date.split("-").map(Number);
    const reads = Date.UTC(ly!, lm! - 1, ld!, l.hour, l.minute, l.second);
    if (reads === wanted) break;
    at -= reads - wanted;
  }
  return new Date(at);
}

/** What a digest job carries for one notice: enough to list it, never more than its first line. */
export interface DigestEntry {
  topic: string;
  title: string;
  body: string | null;
  href: string | null;
}

/** The periodic task: takes what is owed at the digest's hour, and queues one digest per person. Answers how many. */
export async function takeDailyDigests(db: Db, now = new Date()): Promise<number> {
  const { digestHour, defaultTimeZone } = togetherSettings();
  const at = localTime(now, defaultTimeZone);
  if (at.hour !== digestHour || at.minute >= WINDOW_MINUTES) return 0;
  return db.transaction(async (tx) => {
    const inbox = inboxOn(tx);
    const taken = await inbox.takeDigests(connOf(tx));
    if (!taken.length || !mailConfig()) return 0;
    const people = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.id, taken.map((d) => d.userId)), eq(users.kind, "person"), isNull(users.deactivatedAt)));
    const mailable = new Set(people.map((p) => p.id));
    let queued = 0;
    for (const d of taken.filter((t) => mailable.has(t.userId))) {
      // A person who turned the digest off after a notice was written is not mailed it: their choice is read again here.
      const digestTopics = new Set((await inbox.preferences(connOf(tx), d.userId)).topics.filter((t) => t.email === "digest").map((t) => t.id));
      const notices = d.notices.filter((n) => digestTopics.has(n.topic));
      if (!notices.length) continue;
      const entries: DigestEntry[] = notices.slice(0, DIGEST_MAX_ENTRIES).map((n) => ({ topic: n.topic, title: n.title, body: n.body?.split("\n")[0]?.slice(0, 300) ?? null, href: n.href }));
      await enqueueDelivery(tx, DIGEST_KIND, { userId: d.userId, entries, total: notices.length }, { idempotencyKey: `digest:${d.userId}:${now.toISOString().slice(0, 16)}` });
      queued++;
    }
    return queued;
  });
}

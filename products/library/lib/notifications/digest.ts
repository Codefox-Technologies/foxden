/**
 * The daily digest (design §9): one mail a day (or each weekday) at a person's hour,
 * in their time zone, holding everything they chose to get by digest and have not been mailed.
 *
 * - **Finding whose hour has come.** The lane runs `queueDigests` every 5 minutes. A person with entries
 *   owed (`email_state = 'digest'`) whose local hour has reached their digest hour today, on a day their
 *   schedule sends, and who has no digest for today's local date yet, gets one: the entries made before
 *   today's digest time are given that date (`digest_on`), and one `library.deliver.email.digest` job is
 *   enqueued. Entries made since wait for tomorrow's. `digests` is unique per person and local date, so a
 *   clock change that repeats an hour, or two lanes at once, still make one.
 * - **Sending** (`sendDigest`, the job's handler in lib/outbox/handlers/email.ts). §7.5 again: an entry about
 *   a page, share or room its person can no longer reach is left out, and a person switched off, or whose
 *   digest is now off, gets nothing. An empty digest is not sent. The summary of what waits (`waiting.summary`,
 *   lib/waiting/summary.ts) is written here from what the person may open now, as its own group, and left out
 *   when nothing waits any more. The mail's Resend idempotency key is
 *   `digest:<person>:<local date>`, so a retried digest is one mail. A dead one is the `outbox-failed` alert.
 *
 * Time zones are `Intl`'s alone: a local date and hour are read with `Intl.DateTimeFormat`, and a local
 * time's instant is found by asking it, never by an offset written here.
 */
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { email as mailConfig, env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { digests, notifications, users } from "@/lib/db/schema";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { digestMail, type DigestGroup, type Mail } from "@/lib/outsiders/email";
import { getPage } from "@/lib/pages/queries";
import { roomFor } from "@/lib/rooms/rooms";
import { companyName } from "@/lib/settings/company";
import { liveSummary } from "@/lib/waiting/words";
import { noticeSettingsOf, type NoticeSettings } from "./choices";
import { shareReaches } from "./notify";

export const DIGEST_KIND = "library.deliver.email.digest" as const;
/** The most entries one digest lists; the rest are counted, and wait in the inbox. */
export const DIGEST_MAX_ENTRIES = 50;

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

/** A calendar date `days` on (dates only: no zone is involved). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

/** Monday to Friday. */
export function isWeekday(date: string): boolean {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
  return day >= 1 && day <= 5;
}

/**
 * The instant a zone's clocks read `hour`:00 on `date`. Asked of Intl until its reading agrees, so a clock
 * change on the day is the zone's own; an hour a spring change skips lands on the hour after it.
 */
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

type Schedule = Pick<NoticeSettings, "digest" | "digestHour" | "timeZone">;

/**
 * The local date of the digest that will carry something happening at `at`: today's, before today's digest
 * hour, else the next day it sends. A watched page's entry is one per page per this period.
 */
export function digestPeriod(at: Date, s: Schedule): string {
  const l = localTime(at, s.timeZone);
  let date = l.hour >= s.digestHour ? addDays(l.date, 1) : l.date;
  if (s.digest === "weekdays") while (!isWeekday(date)) date = addDays(date, 1);
  return date;
}

/** Today's digest for this schedule, if its time has come: its local date and the instant it was due. */
export function dueDigest(now: Date, s: Schedule): { date: string; due: Date } | null {
  if (s.digest === "off") return null;
  const { date } = localTime(now, s.timeZone);
  if (s.digest === "weekdays" && !isWeekday(date)) return null;
  const due = zonedInstant(date, s.digestHour, s.timeZone);
  return now >= due ? { date, due } : null;
}

/** The periodic task: a digest job for every person whose hour has come and who is owed something. Answers how many. */
export async function queueDigests(db: Db, now = new Date()): Promise<number> {
  if (!mailConfig()) return 0;
  const owed = (await db.execute(sql`SELECT DISTINCT organisation_id, user_id FROM notifications WHERE email_state = 'digest' AND digest_on IS NULL`)) as unknown as Array<{ organisation_id: string; user_id: string }>;
  let queued = 0;
  for (const o of owed) {
    const person = { id: o.user_id, organisationId: o.organisation_id };
    const [user] = await db.select({ kind: users.kind, deactivatedAt: users.deactivatedAt }).from(users).where(and(eq(users.organisationId, person.organisationId), eq(users.id, person.id)));
    if (!user || user.kind !== "person" || user.deactivatedAt) continue;
    const due = dueDigest(now, await noticeSettingsOf(db, person));
    if (!due) continue;
    queued += await db.transaction(async (tx) => {
      const [made] = await tx.insert(digests).values({ ...person, userId: person.id, localDate: due.date, entries: 0 }).onConflictDoNothing().returning({ userId: digests.userId });
      if (!made) return 0;
      const carried = await tx
        .update(notifications)
        .set({ digestOn: due.date })
        .where(and(eq(notifications.organisationId, person.organisationId), eq(notifications.userId, person.id), eq(notifications.emailState, "digest"), isNull(notifications.digestOn), lt(notifications.createdAt, due.due)))
        .returning({ id: notifications.id });
      const where = and(eq(digests.organisationId, person.organisationId), eq(digests.userId, person.id), eq(digests.localDate, due.date));
      if (!carried.length) {
        // Today's time has passed with nothing from before it: today's digest is done, and empty.
        await tx.update(digests).set({ state: "empty" }).where(where);
        return 0;
      }
      await tx.update(digests).set({ entries: carried.length }).where(where);
      await enqueueDelivery(tx, DIGEST_KIND, { organisationId: person.organisationId, userId: person.id, date: due.date }, { idempotencyKey: `digest:${person.id}:${due.date}` });
      return 1;
    });
  }
  return queued;
}

/**
 * The digest a job names, checked again and written as a mail, or null when nothing in it may be sent; and
 * `done`, which marks its entries mailed once it has gone.
 */
export async function composeDigest(db: DbOrTx, payload: { organisationId: string; userId: string; date: string }): Promise<{ mail: Mail | null; done: () => Promise<void> }> {
  const { organisationId, userId, date } = payload;
  const mine = and(eq(notifications.organisationId, organisationId), eq(notifications.userId, userId), eq(notifications.digestOn, date), eq(notifications.emailState, "digest"));
  const digest = and(eq(digests.organisationId, organisationId), eq(digests.userId, userId), eq(digests.localDate, date));
  const nothing = async () => {
    await db.update(notifications).set({ emailState: null, digestOn: null }).where(mine);
    await db.update(digests).set({ state: "empty", entries: 0 }).where(digest);
  };
  const [user] = await db.select().from(users).where(and(eq(users.organisationId, organisationId), eq(users.id, userId)));
  if (!user || user.deactivatedAt || user.kind !== "person") return { mail: null, done: nothing };
  const settings = await noticeSettingsOf(db, user);
  if (settings.digest === "off") return { mail: null, done: nothing };
  const viewer = { id: user.id, organisationId, role: user.role };
  const rows = await db.select().from(notifications).where(mine).orderBy(notifications.createdAt);
  const groups = new Map<string, DigestGroup>();
  const sent: string[] = [];
  for (const r of rows) {
    if (r.kind === "waiting.summary") {
      const live = await liveSummary(db, viewer);
      if (!live) continue;
      sent.push(r.id);
      if (sent.length > DIGEST_MAX_ENTRIES) continue;
      const lines = [...live.spaces, ...live.oldest.map((o) => ({ ...o, line: `Waiting longest: ${o.line}` }))];
      groups.set("Waiting for you", { name: "Waiting for you", entries: lines.map((l) => ({ title: l.line, body: null, link: `${base()}${l.href}` })) });
      continue;
    }
    let where: string;
    if (r.shareId) {
      if (!(await shareReaches(db, viewer, r.shareId, r.pageId ?? undefined))) continue;
      where = "Shared with you";
    } else if (r.pageId) {
      const page = await getPage(db, viewer, r.pageId);
      if (!page) continue;
      where = page.space.name;
    } else if (r.roomId) {
      if (!(await roomFor(db, viewer, r.roomId))) continue;
      where = "Rooms";
    } else where = r.context ?? "Vulpes";
    sent.push(r.id);
    if (sent.length > DIGEST_MAX_ENTRIES) continue;
    const group = groups.get(where) ?? { name: where, entries: [] };
    group.entries.push({ title: r.title, body: r.body?.split("\n")[0] ?? null, link: `${base()}${r.href}` });
    groups.set(where, group);
  }
  if (!sent.length) return { mail: null, done: nothing };
  const mail = digestMail({
    to: user.email,
    organisation: await companyName(db, organisationId),
    groups: [...groups.values()],
    total: sent.length,
    inbox: `${base()}/inbox`,
    settings: `${base()}/settings#settings-notifications`,
    schedule: settings,
  });
  return {
    mail,
    done: async () => {
      await db.transaction(async (tx) => {
        await tx.update(notifications).set({ emailState: "mailed" }).where(and(mine, sql`${notifications.id} = ANY(${sql.param(sent)}::text[])`));
        // What was left out (no longer theirs to read) is owed to no digest.
        await tx.update(notifications).set({ emailState: null, digestOn: null }).where(mine);
        await tx.update(digests).set({ state: "sent", sentAt: new Date(), entries: sent.length }).where(digest);
      });
    },
  };
}

const base = () => env().BASE_URL.replace(/\/+$/, "");

/**
 * Each person's notice choices and settings (design §9), resolved in one order: their
 * own choice, then their organisation's default (./defaults.ts, an admin's), then §9's (./topics.ts) and the
 * operator's hour and zone.
 *
 * - **Per topic:** the inbox on or off, and email `now`, in the `digest`, or `off`
 *   (`notification_choices`, every topic since 0033).
 * - **Per person** (`notice_settings`): the digest (`daily`, `weekdays` or `off`), its hour and time zone
 *   (their organisation's until they confirm their own), "watch what I create or edit" (on), and whether a
 *   mention made by an AI comes like any mention or in the digest; and since 0082 how often they are told what waits
 *   for them to review (`waitingEvery`, their organisation's until they choose; lib/waiting/summary.ts).
 */
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { notificationChoices, noticeSettings, type AiMentions, type DigestSchedule, type WaitingEvery } from "@/lib/db/schema";
import { lookAgain } from "@/lib/waiting/schedule";
import { EMAIL_WHENS, isTimeZone, organisationDefaults, WAITING_EVERY } from "./defaults";
import { TOPICS, type Topic, type TopicChoices } from "./topics";

type Person = { id: string; organisationId: string };

export const DIGEST_SCHEDULES = ["daily", "weekdays", "off"] as const satisfies readonly DigestSchedule[];
export const AI_MENTIONS = ["mention", "digest"] as const satisfies readonly AiMentions[];

export interface NoticeSettings {
  digest: DigestSchedule;
  digestHour: number;
  timeZone: string;
  /** Whether the hour and the zone are the person's own, or their organisation's. */
  ownHour: boolean;
  ownZone: boolean;
  watchOwn: boolean;
  aiMentions: AiMentions;
  /** How often they are told what waits for them (0082), and whether that is their own choice or their organisation's. */
  waitingEvery: WaitingEvery;
  ownWaiting: boolean;
}

/** A person's settings, their organisation's (and the operator's) where they have chosen nothing. */
export async function noticeSettingsOf(db: DbOrTx, user: Person): Promise<NoticeSettings> {
  const [row] = await db.select().from(noticeSettings).where(and(eq(noticeSettings.organisationId, user.organisationId), eq(noticeSettings.userId, user.id)));
  const org = row?.digestHour != null && row.timeZone && isTimeZone(row.timeZone) && row.waitingEvery ? null : await organisationDefaults(db, user.organisationId);
  const ownZone = !!row?.timeZone && isTimeZone(row.timeZone);
  return {
    digest: row?.digest ?? "daily",
    digestHour: row?.digestHour ?? org!.digestHour,
    timeZone: ownZone ? row!.timeZone! : org!.timeZone,
    ownHour: row?.digestHour != null,
    ownZone,
    watchOwn: row?.watchOwn ?? true,
    aiMentions: row?.aiMentions ?? "mention",
    waitingEvery: row?.waitingEvery ?? org!.waitingEvery,
    ownWaiting: row?.waitingEvery != null,
  };
}

export interface SettingsChange {
  digest?: DigestSchedule;
  /** null: back to the organisation's. */
  digestHour?: number | null;
  timeZone?: string | null;
  watchOwn?: boolean;
  aiMentions?: AiMentions;
  /** null: back to the organisation's. */
  waitingEvery?: WaitingEvery | null;
}

/** Changes what the person gave, checked; what they left out stays as it was. */
export async function setNoticeSettings(db: DbOrTx, user: Person, change: SettingsChange): Promise<void> {
  if (change.digest !== undefined && !(DIGEST_SCHEDULES as readonly string[]).includes(change.digest)) throw new Error("Choose daily, weekdays or off.");
  if (change.digestHour != null && !(Number.isInteger(change.digestHour) && change.digestHour >= 0 && change.digestHour <= 23)) throw new Error("Choose an hour from 00:00 to 23:00.");
  if (change.timeZone != null && !isTimeZone(change.timeZone)) throw new Error("Choose a time zone from the list.");
  if (change.aiMentions !== undefined && !(AI_MENTIONS as readonly string[]).includes(change.aiMentions)) throw new Error("That is not a choice Vulpes offers.");
  if (change.waitingEvery != null && !(WAITING_EVERY as readonly string[]).includes(change.waitingEvery)) throw new Error("Choose daily, weekly or off.");
  const set = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined));
  await db
    .insert(noticeSettings)
    .values({ organisationId: user.organisationId, userId: user.id, ...set })
    .onConflictDoUpdate({ target: [noticeSettings.organisationId, noticeSettings.userId], set: { ...set, updatedAt: new Date() } });
  // Their summary of what waits is due by their hour, zone and how often: it is looked at again on the lane's next run.
  if (change.digestHour !== undefined || change.timeZone !== undefined || change.waitingEvery !== undefined) await lookAgain(db, { organisationId: user.organisationId, userId: user.id });
}

export interface ResolvedChoice extends TopicChoices {
  /** Whether this is the person's own choice, or their organisation's default (or §9's). */
  own: boolean;
}

/** Every topic's choice for this person. */
export async function allChoices(db: DbOrTx, user: Person): Promise<Record<Topic, ResolvedChoice>> {
  const rows = await db.select().from(notificationChoices).where(and(eq(notificationChoices.organisationId, user.organisationId), eq(notificationChoices.userId, user.id)));
  const org = await organisationDefaults(db, user.organisationId);
  const out = {} as Record<Topic, ResolvedChoice>;
  for (const topic of TOPICS) {
    const own = rows.find((r) => r.topic === topic);
    out[topic] = own ? { inbox: own.inbox, email: own.emailWhen, own: true } : { ...org.choices[topic], own: false };
  }
  return out;
}

/** One topic's choice for this person. */
export async function choicesFor(db: DbOrTx, user: Person, topic: Topic): Promise<TopicChoices> {
  const [own] = await db
    .select({ inbox: notificationChoices.inbox, email: notificationChoices.emailWhen })
    .from(notificationChoices)
    .where(and(eq(notificationChoices.organisationId, user.organisationId), eq(notificationChoices.userId, user.id), eq(notificationChoices.topic, topic)));
  return own ?? (await organisationDefaults(db, user.organisationId)).choices[topic];
}

export async function setTopicChoices(db: DbOrTx, user: Person, topic: Topic, choices: TopicChoices): Promise<void> {
  if (!(TOPICS as readonly string[]).includes(topic) || !(EMAIL_WHENS as readonly string[]).includes(choices.email)) throw new Error("That is not a choice Vulpes offers.");
  const set = { inbox: choices.inbox, emailWhen: choices.email };
  await db
    .insert(notificationChoices)
    .values({ organisationId: user.organisationId, userId: user.id, topic, ...set })
    .onConflictDoUpdate({ target: [notificationChoices.organisationId, notificationChoices.userId, notificationChoices.topic], set: { ...set, updatedAt: new Date() } });
}

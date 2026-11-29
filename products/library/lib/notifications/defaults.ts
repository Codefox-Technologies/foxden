/**
 * An organisation's notice defaults (design §9): what everyone in it gets until they
 * choose for themselves, its admins' to set on Settings, Notifications. Each topic's inbox and email, the
 * digest hour and the time zone. Until an admin sets them, §9's defaults (./topics.ts) and the operator's
 * `LIBRARY_DIGEST_HOUR` and `LIBRARY_DEFAULT_TIME_ZONE` stand. Nothing here names any organisation's own
 * process: every value is a default someone can change.
 *
 * Since 0082 (H10; lib/waiting/summary.ts): how often everyone is told what waits for them to review
 * (`waitingEvery`, weekly until an admin chooses), and after how many days a waiting item is marked as waiting long
 * (`waitingOverdueDays`, 7).
 */
import { eq } from "drizzle-orm";
import { togetherSettings } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { audit, noticeDefaultChoices, noticeDefaults } from "@/lib/db/schema";
import { lookAgain } from "@/lib/waiting/schedule";
import { newId } from "@/lib/ids";
import type { Viewer } from "@/lib/spaces/access";
import type { WaitingEvery } from "@/lib/db/schema";
import { TOPIC_DEFAULTS, TOPICS, type EmailWhen, type Topic, type TopicChoices } from "./topics";
import { MAX_OVERDUE_DAYS } from "./words";

export { MAX_OVERDUE_DAYS };

export const EMAIL_WHENS = ["now", "digest", "off"] as const satisfies readonly EmailWhen[];
export const WAITING_EVERY = ["daily", "weekly", "off"] as const satisfies readonly WaitingEvery[];
/** Until an admin chooses: a summary of what waits once a week, and an item marked once it has waited a week. */
export const WAITING_DEFAULTS = { every: "weekly" as WaitingEvery, overdueDays: 7 };

/** Whether `zone` is an IANA time zone this runtime knows (Intl's own answer, never a list kept here). */
export function isTimeZone(zone: string): boolean {
  if (!zone || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export interface OrganisationDefaults {
  digestHour: number;
  timeZone: string;
  choices: Record<Topic, TopicChoices>;
  /** How often everyone is told what waits for them (0082). */
  waitingEvery: WaitingEvery;
  /** Days after which a waiting item is marked as waiting long (0082). */
  waitingOverdueDays: number;
  /** Which of the above an admin set (the rest are the operator's or §9's). */
  set: { digestHour: boolean; timeZone: boolean; topics: Topic[]; waitingEvery: boolean; waitingOverdueDays: boolean };
}

export async function organisationDefaults(db: DbOrTx, organisationId: string): Promise<OrganisationDefaults> {
  const operator = togetherSettings();
  const [row] = await db.select().from(noticeDefaults).where(eq(noticeDefaults.organisationId, organisationId));
  const topics = await db.select().from(noticeDefaultChoices).where(eq(noticeDefaultChoices.organisationId, organisationId));
  const choices = { ...TOPIC_DEFAULTS };
  for (const t of topics) if ((TOPICS as readonly string[]).includes(t.topic)) choices[t.topic as Topic] = { inbox: t.inbox, email: t.emailWhen };
  return {
    digestHour: row?.digestHour ?? operator.digestHour,
    timeZone: row?.timeZone && isTimeZone(row.timeZone) ? row.timeZone : operator.defaultTimeZone,
    choices,
    waitingEvery: row?.waitingEvery ?? WAITING_DEFAULTS.every,
    waitingOverdueDays: row?.waitingOverdueDays ?? WAITING_DEFAULTS.overdueDays,
    set: { digestHour: row?.digestHour != null, timeZone: !!row?.timeZone, topics: topics.map((t) => t.topic as Topic), waitingEvery: row?.waitingEvery != null, waitingOverdueDays: row?.waitingOverdueDays != null },
  };
}

export interface DefaultsChange {
  digestHour?: number;
  timeZone?: string;
  choices?: Partial<Record<Topic, TopicChoices>>;
  waitingEvery?: WaitingEvery;
  waitingOverdueDays?: number;
}

/** An admin sets the organisation's defaults: refused for anyone else, checked, and audited. */
export async function setOrganisationDefaults(db: DbOrTx, admin: Viewer, change: DefaultsChange): Promise<void> {
  if (admin.role !== "admin") throw new Error("Only a manager can change everyone's defaults.");
  if (change.digestHour !== undefined && !(Number.isInteger(change.digestHour) && change.digestHour >= 0 && change.digestHour <= 23)) throw new Error("Choose an hour from 00:00 to 23:00.");
  if (change.timeZone !== undefined && !isTimeZone(change.timeZone)) throw new Error("Choose a time zone from the list.");
  if (change.waitingEvery !== undefined && !(WAITING_EVERY as readonly string[]).includes(change.waitingEvery)) throw new Error("Choose daily, weekly or off.");
  if (change.waitingOverdueDays !== undefined && !(Number.isInteger(change.waitingOverdueDays) && change.waitingOverdueDays >= 1 && change.waitingOverdueDays <= MAX_OVERDUE_DAYS)) {
    throw new Error(`Choose a number of days from 1 to ${MAX_OVERDUE_DAYS}.`);
  }
  for (const [topic, c] of Object.entries(change.choices ?? {})) {
    if (!(TOPICS as readonly string[]).includes(topic) || !c || !(EMAIL_WHENS as readonly string[]).includes(c.email)) throw new Error("That is not a choice Vulpes offers.");
  }
  const now = new Date();
  const write = async (tx: DbOrTx) => {
    if (change.digestHour !== undefined || change.timeZone !== undefined || change.waitingEvery !== undefined || change.waitingOverdueDays !== undefined) {
      const set = {
        ...(change.digestHour !== undefined ? { digestHour: change.digestHour } : {}),
        ...(change.timeZone !== undefined ? { timeZone: change.timeZone } : {}),
        ...(change.waitingEvery !== undefined ? { waitingEvery: change.waitingEvery } : {}),
        ...(change.waitingOverdueDays !== undefined ? { waitingOverdueDays: change.waitingOverdueDays } : {}),
        updatedBy: admin.id,
        updatedAt: now,
      };
      await tx.insert(noticeDefaults).values({ organisationId: admin.organisationId, ...set }).onConflictDoUpdate({ target: noticeDefaults.organisationId, set });
      // When each summary of what waits is due follows the hour, the zone and how often: everyone is looked at again.
      if (change.digestHour !== undefined || change.timeZone !== undefined || change.waitingEvery !== undefined) await lookAgain(tx, { organisationId: admin.organisationId });
    }
    for (const [topic, c] of Object.entries(change.choices ?? {})) {
      const set = { inbox: c!.inbox, emailWhen: c!.email, updatedAt: now };
      await tx.insert(noticeDefaultChoices).values({ organisationId: admin.organisationId, topic, ...set }).onConflictDoUpdate({ target: [noticeDefaultChoices.organisationId, noticeDefaultChoices.topic], set });
    }
    await tx.insert(audit).values({ id: newId("aud"), organisationId: admin.organisationId, actorId: admin.id, action: "notices.defaults", subjectKind: "organisation", subjectId: admin.organisationId, detail: { ...change } });
  };
  await db.transaction(write);
}

import { createPreferenceStore, type Choice } from "@codefox/shared/notifications/preferences";
import { readPreferencesChange, type EmailPreferences, type PreferencesChange } from "@codefox/shared/notifications/email";
import type { Database } from "@/lib/db/client";
import { staffNotificationPreferences } from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { TOPIC_LIST } from "./notification-words";

/**
 * What each person wants from the bell, per topic (migration 0034): the suite's preference store over Culpeo's
 * table, and the one decision `notify` (lib/domain/notifications.ts) makes with it at each fan-out.
 */
export const notificationPreferences = createPreferenceStore({ table: staffNotificationPreferences });

/** The wire the bell's settings modal reads. `mail` says whether this install can send email at all. */
export function preferencesFor(db: Database, userId: string, mail: boolean): Promise<EmailPreferences> {
  return notificationPreferences.preferencesOf(db, userId, TOPIC_LIST, { mail });
}

export async function applyPreferences(db: Database, userId: string, change: PreferencesChange): Promise<void> {
  await notificationPreferences.apply(db, userId, TOPIC_LIST, change);
}

/**
 * One person's change to their own bell settings, as the settings modal (`PATCH /api/notifications/preferences`) and
 * `set_notification_preferences` both send it: held to what this person can choose, applied in one transaction, and
 * answered with the settings as they now stand.
 */
export async function changePreferences(db: Database, userId: string, body: unknown, mail: boolean): Promise<EmailPreferences> {
  const current = await preferencesFor(db, userId, mail);
  const change = readPreferencesChange(body, current);
  if (!change) throw new AppError("invalid_request", 400, "Send choices (a topic to now or off) or inbox (a topic to true or false).");
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await applyPreferences(tx, userId, change);
    return preferencesFor(tx, userId, mail);
  });
}

/** A person who could hear about an event, before their choices are read. */
export type Candidate = {
  id: string;
  /** They have an unread row of this kind on this conversation already: it says it, so nothing new is written. */
  told: boolean;
  /** They were emailed about this kind on this conversation inside the cool-down, or since that unread row was written. */
  mailed: boolean;
};

/**
 * Who gets a feed row and who gets an email, from the candidates and what each wants for the topic. A person with the
 * topic's feed off gets no row; an email goes only to someone who chose "now" and was not mailed about the same thing
 * already (`mailed`). An unread row alone does not hold the email back: someone who turned email on while it sat in the
 * bell was never mailed about it. Whoever acted, and any agent principal, never reaches the candidates.
 */
export function fanOut(candidates: readonly Candidate[], wants: ReadonlyMap<string, Choice>): { feed: string[]; mail: string[] } {
  const feed: string[] = [];
  const mail: string[] = [];
  for (const person of candidates) {
    const choice = wants.get(person.id);
    if (!choice) continue;
    if (choice.inbox && !person.told) feed.push(person.id);
    if (choice.email === "now" && !person.mailed) mail.push(person.id);
  }
  return { feed, mail };
}

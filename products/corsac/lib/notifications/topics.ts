import { createPreferenceStore, type TopicSpec } from "@codefox/shared/notifications/preferences.ts";
import type { EmailPreferences, PreferencesChange } from "@codefox/shared/notifications/email.ts";
import type { DbOrTx } from "@/lib/db/client";
import { notificationPreferences } from "@/lib/db/schema";

/**
 * What a person can choose to hear about (migration 0040): one topic per
 * lifecycle event the feed raises (lib/notifications/service.ts). Corsac has
 * no digest, so email is at once or off. The defaults are what everyone had
 * before the choice existed: in the feed, not emailed.
 */

/** The lifecycle events that raise an in-app notification. */
export type NotifiableEvent = "recipient.signed" | "document.completed" | "recipient.declined" | "document.expired";

const offers = ["now", "off"] as const;
const defaults = { inbox: true, email: "off" } as const;

export const TOPIC_OF_EVENT: Record<NotifiableEvent, TopicSpec> = {
  "recipient.signed": { id: "signed", label: "Signatures", hint: "Someone signs a document.", offers, defaults },
  "recipient.declined": { id: "declined", label: "Declines", hint: "Someone declines to sign a document.", offers, defaults },
  "document.completed": { id: "completed", label: "Completed documents", hint: "Everyone has signed a document.", offers, defaults },
  "document.expired": { id: "expired", label: "Expired documents", hint: "A document passes its deadline unsigned.", offers, defaults },
};

/** In the order the settings draw them. */
export const TOPICS: readonly TopicSpec[] = [
  TOPIC_OF_EVENT["recipient.signed"],
  TOPIC_OF_EVENT["recipient.declined"],
  TOPIC_OF_EVENT["document.completed"],
  TOPIC_OF_EVENT["document.expired"],
];

/** The suite's preference store over Corsac's table. */
export const preferenceStore = createPreferenceStore({ table: notificationPreferences });

/** The wire the bell's settings read. `mail`: whether this instance can send email at all. */
export function preferencesOf(dbx: DbOrTx, userId: string, mail: boolean): Promise<EmailPreferences> {
  return preferenceStore.preferencesOf(dbx, userId, TOPICS, { mail });
}

/** Stores a change already read by `readPreferencesChange`. */
export function applyPreferences(dbx: DbOrTx, userId: string, change: PreferencesChange): Promise<void> {
  return preferenceStore.apply(dbx, userId, TOPICS, change);
}

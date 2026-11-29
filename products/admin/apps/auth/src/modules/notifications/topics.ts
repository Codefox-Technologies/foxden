import { createPreferenceStore, type TopicSpec } from "@codefox/shared/notifications/preferences.ts";
import type { EmailPreferences, PreferencesChange } from "@codefox/shared/notifications/email.ts";
import type { DbOrTx } from "@/db/client";
import { notificationPreferences } from "@/db/schema";

/**
 * What a person who uses this console can choose to hear about in its bell (migration 0043). One topic per kind of
 * moment a notice is written for (`./service.ts`, `./watch.ts`). Each is in the bell until the person turns it off.
 *
 * Admin sends no notification mail: its only mail path is the optional sign-in link (`modules/email/send.ts`), with
 * no outbox or job queue behind it, and invariant 5 keeps invitations off mail too. So every topic offers `off` only
 * and the wire says `mail: false`, which leaves the modal with the in-app switch and the Desktop row.
 */

/** Whether this console emails notices. It does not (see above). */
export const NOTIFICATION_MAIL = false;

const offers = ["off"] as const;
const defaults = { inbox: true, email: "off" } as const;

export const TOPIC = {
  access: { id: "access", label: "New people", hint: "Someone accepts an invitation, joins by your domain, or is made a workspace owner by it.", offers, defaults },
  health: { id: "health", label: "Product health", hint: "A connected product stops answering Admin, or something in its setup goes missing.", offers, defaults },
  ai: { id: "ai", label: "AI gateway", hint: "A product's AI calls are refused: a limit reached or a vendor key missing.", offers, defaults },
  security: { id: "security", label: "Connections and keys", hint: "An assistant is connected to the foxden gateway, or a key or client is made for an agent.", offers, defaults },
  delivery: { id: "delivery", label: "Event deliveries", hint: "An agent event endpoint keeps failing and Admin gives up on a delivery.", offers, defaults },
} as const satisfies Record<string, TopicSpec>;

export type TopicId = keyof typeof TOPIC;

/** In the order the settings draw them. */
export const TOPICS: readonly TopicSpec[] = [TOPIC.access, TOPIC.health, TOPIC.ai, TOPIC.security, TOPIC.delivery];

/** The suite's preference store over Admin's table. */
export const preferenceStore = createPreferenceStore({ table: notificationPreferences });

/** The wire the bell's settings read. */
export function preferencesOf(dbx: DbOrTx, identityId: string): Promise<EmailPreferences> {
  return preferenceStore.preferencesOf(dbx, identityId, TOPICS, { mail: NOTIFICATION_MAIL });
}

/** Stores a change already read by `readPreferencesChange`. */
export function applyPreferences(dbx: DbOrTx, identityId: string, change: PreferencesChange): Promise<void> {
  return preferenceStore.apply(dbx, identityId, TOPICS, change);
}

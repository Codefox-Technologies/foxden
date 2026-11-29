import { createPreferenceStore, type TopicSpec } from "@codefox/shared/notifications/preferences.ts";
import { readPreferencesChange, type EmailPreferences, type PreferencesChange } from "@codefox/shared/notifications/email.ts";
import type { DbOrTx } from "@/lib/db/client";
import { notificationPreferences, type NotificationKind } from "@/lib/db/schema/notifications";

/**
 * What a person can choose to hear about (migration 0092): the bell's kinds (0090, 0093) in the
 * five groups the console already names: the worklist, callbacks, alerts, the lists a person
 * runs, and the dialer they sit at. The one choice is whether a topic reaches the feed, and the
 * default is what everyone had before the choice existed: in the feed.
 *
 * Cape sends no email, so it offers no email choice: the wire carries none
 * (`preferencesOf`), and one an older page still sends is answered and not stored (`readChange`).
 * A choice stored before then stays in its row, read by nothing.
 */

/** What a row may hold in `email_when` (0092). Kept so a change to the in-app switch leaves that half of the row as it was. */
const offers = ["now", "off"] as const;
const defaults = { inbox: true, email: "off" } as const;

/** The bell's kinds in the five groups the settings draw. */
export const TOPIC_OF_KIND: Record<NotificationKind, TopicSpec> = {
  voicemail: { id: "worklist", label: "The worklist", hint: "A voicemail or missed call lands on the worklist.", offers, defaults },
  missed: { id: "worklist", label: "The worklist", hint: "A voicemail or missed call lands on the worklist.", offers, defaults },
  callback_due: { id: "callbacks", label: "Callbacks", hint: "A callback falls due, or a lead gives you one.", offers, defaults },
  team_callback_due: { id: "callbacks", label: "Callbacks", hint: "A callback falls due, or a lead gives you one.", offers, defaults },
  callback_given: { id: "callbacks", label: "Callbacks", hint: "A callback falls due, or a lead gives you one.", offers, defaults },
  alert: { id: "alerts", label: "Alerts", hint: "An alert is raised for a lead.", offers, defaults },
  list_ready: { id: "lists", label: "Your lists", hint: "A list you run finishes processing, or fails.", offers, defaults },
  list_failed: { id: "lists", label: "Your lists", hint: "A list you run finishes processing, or fails.", offers, defaults },
  power_paused: { id: "dialer", label: "The dialer", hint: "Power dialing pauses, or your console is taken offline.", offers, defaults },
  taken_offline: { id: "dialer", label: "The dialer", hint: "Power dialing pauses, or your console is taken offline.", offers, defaults },
};

/** In the order the settings draw them. */
export const TOPICS: readonly TopicSpec[] = [
  TOPIC_OF_KIND.voicemail,
  TOPIC_OF_KIND.callback_due,
  TOPIC_OF_KIND.alert,
  TOPIC_OF_KIND.list_ready,
  TOPIC_OF_KIND.power_paused,
];

/** The suite's preference store over Cape's table. */
export const preferenceStore = createPreferenceStore({ table: notificationPreferences });

/**
 * The wire the bell's settings read: each topic's in-app switch. No topic offers an email choice and `mail` is
 * false, whatever a row holds, because Cape sends no email.
 */
export async function preferencesOf(dbx: DbOrTx, userId: string): Promise<EmailPreferences> {
  const stored = await preferenceStore.preferencesOf(dbx, userId, TOPICS, { mail: false });
  return { ...stored, topics: stored.topics.map((topic) => ({ ...topic, email: "off", offers: [] })) };
}

/**
 * Reads a PATCH body against what a person can choose here: the in-app switch per topic. An email choice (`choices`,
 * which a page loaded earlier can still send) is dropped unread. "nothing" is a body that held only that:
 * the route answers it with the choices as they stand and stores nothing. Null is a body that is not a change.
 */
export function readChange(body: unknown, current: EmailPreferences): PreferencesChange | "nothing" | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const { choices, ...rest } = body as Record<string, unknown>;
  if (choices !== undefined && Object.keys(rest).length === 0) return "nothing";
  return readPreferencesChange(rest, current);
}

/** Stores a change already read by `readChange`. */
export function applyPreferences(dbx: DbOrTx, userId: string, change: PreferencesChange): Promise<void> {
  return preferenceStore.apply(dbx, userId, TOPICS, change);
}

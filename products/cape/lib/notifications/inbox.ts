import { createInbox, type TopicSpec } from "@codefox/shared/notifications/inbox.ts";
import { drizzleRunner } from "@codefox/shared/notifications/inbox-drizzle.ts";
import type { DbOrTx } from "@/lib/db/client";

/** Cape sends no notice email, so every topic offers `off` only. */
const offers = ["off"] as const;
const defaults = { inbox: true, email: "off" } as const;

const worklist: TopicSpec = { id: "worklist", label: "Missed calls and voicemails", hint: "A voicemail or missed call is waiting in Follow-ups.", offers, defaults };
const callbacks: TopicSpec = { id: "callbacks", label: "Callbacks", hint: "A callback falls due, or a lead gives you one.", offers, defaults };
const alerts: TopicSpec = { id: "alerts", label: "Alerts", hint: "An alert is raised for a lead.", offers, defaults };
const lists: TopicSpec = { id: "lists", label: "Your lists", hint: "A list you run finishes processing, or fails.", offers, defaults };
const dialer: TopicSpec = { id: "dialer", label: "The dialer", hint: "Auto-dial pauses, or you are taken offline.", offers, defaults };

export const TOPICS: readonly TopicSpec[] = [worklist, callbacks, alerts, lists, dialer];

export const TOPIC_OF_KIND = {
  voicemail: worklist.id, missed: worklist.id,
  callback_due: callbacks.id, team_callback_due: callbacks.id, callback_given: callbacks.id,
  alert: alerts.id,
  list_ready: lists.id, list_failed: lists.id,
  power_paused: dialer.id, taken_offline: dialer.id,
} as const;
export type NotificationKind = keyof typeof TOPIC_OF_KIND;

export const inbox = createInbox({ topics: TOPICS, mail: false });

export const conn = (dbx: DbOrTx) => drizzleRunner(dbx);

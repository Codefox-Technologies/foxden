import { createPreferenceStore, type Choice, type TopicSpec } from "@codefox/shared/notifications/preferences";
import type { EmailPreferences, PreferencesChange } from "@codefox/shared/notifications/email";
import type { DbOrTx } from "@/db/client";
import { notificationPreferences } from "@/db/schema";
import { features } from "@/config/env";
import { renameRecords, type RecordNouns } from "@/modules/leads/noun";
import type { NoticeKind } from "./feed";

/**
 * What a person can choose to hear about (migration 0221): one topic per kind
 * of row the feed writes (`NoticeKind`, `feed.ts`), the bell's settings modal
 * drawing the in-app switch and the email choice for each. Fennec has no
 * digest, so email is at once or off. The defaults are what everyone had
 * before the choice existed: in the bell, not emailed.
 *
 * A person's choice only narrows. Who a notice is for is still the
 * organisation's (`notification_rules`, a task's owner, the admins); this file
 * decides, for each person already named, whether the row is written and
 * whether an email follows. The push to their devices is its own channel
 * (Settings, push) and is not touched here.
 */

const offers = ["now", "off"] as const;
const defaults = { inbox: true, email: "off" } as const;

/** The topic each kind of row falls under. `other` (a notice that opens nothing) has none: it always reaches the bell. */
export const TOPIC_OF_KIND: Record<NoticeKind, TopicSpec | null> = {
  lead: { id: "leads", label: "Leads and contacts", hint: "A new lead arrives, an enquiry comes back, a partner refers somebody, or a rule tells you about one.", offers, defaults },
  deal: { id: "deals", label: "Deals", hint: "A client opens a document, a stage move is proposed, or a rule tells you about a deal.", offers, defaults },
  task: { id: "tasks", label: "Tasks", hint: "A task comes due, your daily task summary, or a missed call to return.", offers, defaults },
  partner: { id: "partners", label: "Partnership leads", hint: "A partnership lead arrives.", offers, defaults },
  acquisition: { id: "acquisition", label: "Prospecting", hint: "A campaign has new companies ready for action.", offers, defaults },
  // A failure an admin has to act on cannot be switched off in the bell; it can still be mailed.
  attention: { id: "attention", label: "Needs attention", hint: "Something failed or needs a manager: a campaign, a prepared document, a template, sign-in attempts.", offers, defaults, inboxChoice: false },
  other: null,
};

/** In the order the settings draw them. */
const ALL_TOPICS: readonly TopicSpec[] = (["lead", "deal", "task", "partner", "acquisition", "attention"] as const).map((k) => TOPIC_OF_KIND[k]!);

/** The topics this instance has: one whose module is switched off (`DISABLED_MODULES`) draws nothing. */
export function topics(): readonly TopicSpec[] {
  return ALL_TOPICS.filter(
    (t) => (t.id !== "partners" || features.module("partners")) && (t.id !== "acquisition" || features.module("acquisition")),
  );
}

/** The suite's preference store over Fennec's table. */
export const preferenceStore = createPreferenceStore({ table: notificationPreferences });

/** The wire the bell's settings read, in the instance's own words for a lead, a deal and a partner. `mail`: whether this instance can send email at all. */
export async function preferencesOf(dbx: DbOrTx, userId: string, nouns: RecordNouns): Promise<EmailPreferences> {
  const wire = await preferenceStore.preferencesOf(dbx, userId, topics(), { mail: features.email() });
  return { ...wire, topics: wire.topics.map((t) => ({ ...t, label: renameRecords(t.label, nouns), hint: t.hint ? renameRecords(t.hint, nouns) : t.hint })) };
}

/** Stores a change already read by `readPreferencesChange`. */
export function applyPreferences(dbx: DbOrTx, userId: string, change: PreferencesChange): Promise<void> {
  return preferenceStore.apply(dbx, userId, topics(), change);
}

/**
 * For a fan-out: of these people, who gets the bell row and who an email. A
 * person with no stored choice is the default, so nobody changes on deploy.
 */
export function fanOut(userIds: readonly string[], wants: ReadonlyMap<string, Choice>): { inbox: string[]; email: string[] } {
  return {
    inbox: userIds.filter((id) => wants.get(id)?.inbox !== false),
    email: userIds.filter((id) => wants.get(id)?.email === "now"),
  };
}

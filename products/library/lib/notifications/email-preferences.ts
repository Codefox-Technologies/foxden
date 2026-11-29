/**
 * Library's notification choices on the wire the suite's settings modal reads (`@codefox/shared/notifications/email`):
 * each topic as Settings, Notifications draws it (./words.ts), its in-app switch and email choice, its default
 * named, the digest's schedule, and whether this Vulpes can send mail at all. The choices themselves stay where they
 * are (./choices.ts, `notification_choices` and `notice_settings`); the digest's hour and zone, watching and AI
 * mentions stay on Settings, Notifications.
 */
import { applyPreferencesChange, type EmailPreferences, type PreferencesChange } from "@codefox/shared/notifications/email.ts";
import type { DbOrTx } from "@/lib/db/client";
import { DIGEST_SCHEDULES, allChoices, noticeSettingsOf, setNoticeSettings, setTopicChoices, type NoticeSettings, type ResolvedChoice } from "./choices";
import { EMAIL_WHENS } from "./defaults";
import { TOPICS, type Topic } from "./topics";
import { DIGEST_WORDS, NOTIFICATION_SETTINGS_HREF, TOPIC_WORDS } from "./words";

type Person = { id: string; organisationId: string };

/** A person's resolved choices as the modal draws them, in Settings' order. */
export function toEmailPreferences(choices: Record<Topic, ResolvedChoice>, mail: boolean, digest?: Pick<NoticeSettings, "digest">): EmailPreferences {
  return {
    topics: TOPICS.map((topic) => ({
      id: topic,
      label: TOPIC_WORDS[topic].label,
      hint: TOPIC_WORDS[topic].hint,
      email: choices[topic].email,
      offers: EMAIL_WHENS,
      own: choices[topic].own,
      inbox: choices[topic].inbox,
    })),
    mail,
    settingsHref: NOTIFICATION_SETTINGS_HREF,
    digest: digest ? { value: digest.digest, options: DIGEST_SCHEDULES.map((d) => ({ value: d, label: DIGEST_WORDS[d] })) } : null,
  };
}

export async function emailPreferencesOf(db: DbOrTx, user: Person, mail: boolean): Promise<EmailPreferences> {
  const [choices, settings] = await Promise.all([allChoices(db, user), noticeSettingsOf(db, user)]);
  return toEmailPreferences(choices, mail, settings);
}

/**
 * Applies a change already read against the person's choices (`readPreferencesChange`): each changed topic keeps
 * the half it did not change, and a digest change goes to their notice settings. Answers with what they now have.
 */
export async function setEmailPreferences(db: DbOrTx, user: Person, current: EmailPreferences, change: PreferencesChange): Promise<EmailPreferences> {
  const choices = await allChoices(db, user);
  for (const topic of new Set([...Object.keys(change.email), ...Object.keys(change.inbox)]) as Set<Topic>) {
    await setTopicChoices(db, user, topic, { inbox: change.inbox[topic] ?? choices[topic].inbox, email: change.email[topic] ?? choices[topic].email });
  }
  if (change.digest !== undefined) await setNoticeSettings(db, user, { digest: change.digest as NoticeSettings["digest"] });
  return applyPreferencesChange(current, change);
}

/**
 * One choice per app for all its topics: bell and email, bell only, or off. A level only reads and sets the topics
 * together.
 * - "Bell and email" puts each topic on the email choice it starts with; an app whose topics all start with none
 * mails each at once, or in its digest where that is all it offers.
 * - "Off" leaves on what a product does not let a person turn off (`inbox` absent).
 * - A mix no level names is null, and nothing changes until the person picks one.
 * Dependency-free.
 */
import type { EmailTopic, EmailWhen, PreferencesChange } from "./email.ts";

export type NoticeLevel = "email" | "bell" | "off";

type Topic = Pick<EmailTopic, "id" | "email" | "offers" | "standard" | "inbox">;

/** The levels an app offers: no "Bell and email" where none of its topics can be mailed. */
export function levelsOffered(topics: readonly Topic[]): NoticeLevel[] {
  return topics.some((t) => t.offers.some((o) => o !== "off")) ? ["email", "bell", "off"] : ["bell", "off"];
}

function emailAt(level: NoticeLevel, topic: Topic, someStart: boolean): EmailWhen {
  if (level !== "email") return topic.offers.includes("off") ? "off" : topic.email;
  if (someStart) return topic.standard ?? "off";
  return topic.offers.includes("now") ? "now" : topic.offers.includes("digest") ? "digest" : "off";
}

/** What moves these topics to a level: only what differs from now. */
export function changeToLevel(topics: readonly Topic[], level: NoticeLevel): PreferencesChange {
  const someStart = topics.some((t) => t.standard !== undefined && t.standard !== "off");
  const change: PreferencesChange = { email: {}, inbox: {} };
  for (const topic of topics) {
    const email = emailAt(level, topic, someStart);
    if (email !== topic.email) change.email[topic.id] = email;
    if (topic.inbox !== undefined && topic.inbox !== (level !== "off")) change.inbox[topic.id] = level !== "off";
  }
  return change;
}

/** The level these topics are at, or null for a mix no level names. */
export function levelOf(topics: readonly Topic[]): NoticeLevel | null {
  return (
    levelsOffered(topics).find((level) => {
      const change = changeToLevel(topics, level);
      return Object.keys(change.email).length === 0 && Object.keys(change.inbox).length === 0;
    }) ?? null
  );
}

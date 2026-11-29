// What each bell row says (migration 0033), and what each kind is called in the bell's settings (0034). Pure, so the
// server writing the sentence and the bell drawing it (components/NotificationBell.tsx) read one table, and tests
// read it without a database.
import type { TopicSpec } from "@codefox/shared/notifications/preferences";

export const NOTIFICATION_KINDS = [
  "conversation_new",
  "conversation_assigned",
  "agent_handoff",
  "visitor_replied",
  "note_mention",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** What the actor did, after their name: "Maya Patel started a conversation". */
export const NOTIFICATION_VERBS: Record<NotificationKind, string> = {
  conversation_new: "started a conversation",
  conversation_assigned: "assigned you a conversation",
  agent_handoff: "handed a conversation to people",
  visitor_replied: "wrote again",
  note_mention: "mentioned you in a note",
};

/**
 * One settings topic per kind (migration 0034), as the bell's notification settings draw them. Every topic starts in
 * the feed with no email, so a deploy sends nobody new mail; a person turns email on for themselves. There is no
 * digest, so a topic offers at once or off.
 */
export const NOTIFICATION_TOPICS: Record<NotificationKind, TopicSpec> = {
  conversation_new: { id: "conversation_new", label: "New conversations", hint: "A visitor starts a conversation in an inbox you can see.", offers: ["now", "off"], defaults: { inbox: true, email: "off" } },
  conversation_assigned: { id: "conversation_assigned", label: "Assigned to you", hint: "A teammate gives you a conversation.", offers: ["now", "off"], defaults: { inbox: true, email: "off" } },
  agent_handoff: { id: "agent_handoff", label: "Handoffs from the agent", hint: "The agent hands a conversation to people.", offers: ["now", "off"], defaults: { inbox: true, email: "off" } },
  visitor_replied: { id: "visitor_replied", label: "Replies on yours", hint: "A visitor writes again on a conversation you hold.", offers: ["now", "off"], defaults: { inbox: true, email: "off" } },
  note_mention: { id: "note_mention", label: "Mentions in notes", hint: "A teammate @mentions you in an internal note.", offers: ["now", "off"], defaults: { inbox: true, email: "off" } },
};

/** The topics in the order the settings list them: the kinds' own order. */
export const TOPIC_LIST: readonly TopicSpec[] = NOTIFICATION_KINDS.map((kind) => NOTIFICATION_TOPICS[kind]);

export function notificationText(kind: NotificationKind, actorName: string): string {
  return `${actorName} ${NOTIFICATION_VERBS[kind]}`;
}

/**
 * The people a note tags. The composer inserts "@Name " (components/Mentions.tsx), and names carry spaces, so this
 * looks for each candidate's whole name after an @ with a word boundary behind it: "@Ann" does not tag Anna.
 */
export function mentionedIn<T extends { name: string }>(body: string, people: readonly T[]): T[] {
  if (!body.includes("@")) return [];
  return people.filter(({ name }) => {
    const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return escaped !== "" && new RegExp(`(^|\\s)@${escaped}(?=$|[\\s.,;:!?)'"’])`, "iu").test(body);
  });
}

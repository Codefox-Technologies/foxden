// What each notice says, and what each kind is called in the bell's settings. The sentence is rendered when the event
// happens (lib/domain/notifications.ts) and stored as it reads. Pure, so tests read it without a database.
import type { NoticeTone, TopicSpec } from "@codefox/shared/notifications/inbox";

export const NOTIFICATION_KINDS = [
  "conversation_new",
  "client_conversation",
  "conversation_assigned",
  "agent_handoff",
  "visitor_replied",
  "note_mention",
  "knowledge_page",
  "work_finished",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const WAITING_KINDS: readonly NotificationKind[] = ["conversation_new", "client_conversation", "agent_handoff", "visitor_replied"];

/** What the actor did, after their name: "Maya Patel started a conversation". */
const NOTIFICATION_VERBS: Record<NotificationKind, string> = {
  conversation_new: "started a conversation",
  client_conversation: "started a conversation",
  conversation_assigned: "assigned you a conversation",
  agent_handoff: "handed a conversation to people",
  visitor_replied: "wrote again",
  note_mention: "mentioned you in a note",
  knowledge_page: "changed in Documents",
  work_finished: "is done",
};

/** How each kind is drawn: somebody has to pick up a handoff, a mention is news rather than a task. */
export const NOTIFICATION_TONES: Record<NotificationKind, NoticeTone> = {
  conversation_new: "accent",
  client_conversation: "accent",
  conversation_assigned: "accent",
  agent_handoff: "warning",
  visitor_replied: "accent",
  note_mention: "neutral",
  knowledge_page: "warning",
  work_finished: "accent",
};

/** Every topic starts with no email, so a deploy sends nobody new mail. */
export const NOTIFICATION_TOPICS: Record<NotificationKind, TopicSpec> = {
  conversation_new: { id: "conversation_new", label: "New conversations", hint: "A visitor starts a conversation in an inbox you can see.", offers: ["now", "off"], defaults: { inbox: true, email: "off" } },
  client_conversation: { id: "client_conversation", label: "Your clients", hint: "Somebody starts a conversation with the email of a client you look after in Fennec.", offers: ["now", "off"], defaults: { inbox: true, email: "off" } },
  conversation_assigned: { id: "conversation_assigned", label: "Assigned to you", hint: "A teammate gives you a conversation.", offers: ["now", "off"], defaults: { inbox: true, email: "off" } },
  agent_handoff: { id: "agent_handoff", label: "Handoffs from the agent", hint: "The agent hands a conversation to people.", offers: ["now", "off"], defaults: { inbox: true, email: "off" } },
  visitor_replied: { id: "visitor_replied", label: "Replies on yours", hint: "A visitor writes again on a conversation you hold.", offers: ["now", "off"], defaults: { inbox: true, email: "off" } },
  note_mention: { id: "note_mention", label: "Mentions in notes", hint: "A teammate @mentions you in an internal note.", offers: ["now", "off"], defaults: { inbox: true, email: "off" } },
  knowledge_page: { id: "knowledge_page", label: "Pages your answers come from", hint: "A page in Documents that Support answers from has changed, or is not given out any more. For people who can manage Support.", offers: ["now", "off"], defaults: { inbox: true, email: "off" } },
  work_finished: { id: "work_finished", label: "Work that is done", hint: "An item made from a conversation of yours is finished, so the customer can be told.", offers: ["now", "off"], defaults: { inbox: true, email: "off" } },
};

/** The topics in the order the settings list them: the kinds' own order. */
export const TOPIC_LIST: readonly TopicSpec[] = NOTIFICATION_KINDS.map((kind) => NOTIFICATION_TOPICS[kind]);

export function notificationText(kind: NotificationKind, actorName: string): string {
  return `${actorName} ${NOTIFICATION_VERBS[kind]}`;
}

/**
 * Names carry spaces, so this looks for each candidate's whole name after an @ with a word boundary behind it: "@Ann"
 * does not tag Anna.
 */
export function mentionedIn<T extends { name: string }>(body: string, people: readonly T[]): T[] {
  if (!body.includes("@")) return [];
  return people.filter(({ name }) => {
    const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return escaped !== "" && new RegExp(`(^|\\s)@${escaped}(?=$|[\\s.,;:!?)'"’])`, "iu").test(body);
  });
}

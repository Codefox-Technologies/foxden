import type { TopicSpec } from "@codefox/shared/notifications/inbox.ts";

/** Corsac has no digest, so email is at once or off. The default is the bell, not email. */

export type NotifiableEvent = "recipient.signed" | "document.completed" | "recipient.declined" | "document.expired";

const offers = ["now", "off"] as const;
const defaults = { inbox: true, email: "off" } as const;

export const TOPIC_OF_EVENT: Record<NotifiableEvent, TopicSpec> = {
  "recipient.signed": { id: "signed", label: "Signatures", hint: "Someone signs a document.", offers, defaults },
  "recipient.declined": { id: "declined", label: "Declines", hint: "Someone declines to sign a document.", offers, defaults },
  "document.completed": { id: "completed", label: "Completed documents", hint: "Everyone has signed a document.", offers, defaults },
  "document.expired": { id: "expired", label: "Expired documents", hint: "A document passes its deadline unsigned.", offers, defaults },
};

export const TOPICS: readonly TopicSpec[] = [
  TOPIC_OF_EVENT["recipient.signed"],
  TOPIC_OF_EVENT["recipient.declined"],
  TOPIC_OF_EVENT["document.completed"],
  TOPIC_OF_EVENT["document.expired"],
];

import type { TopicSpec } from "@codefox/shared/notifications/inbox.ts";

/** Every topic offers `off` only and the wire says `mail: false`: Admin sends no notification mail. */

export const NOTIFICATION_MAIL = false;

const offers = ["off"] as const;
const defaults = { inbox: true, email: "off" } as const;

export const TOPIC = {
  access: { id: "access", label: "People and access", hint: "Someone asks for an app or is given one they asked for, accepts an invitation, joins by your domain, or is made a workspace owner by it.", offers, defaults },
  health: { id: "health", label: "Product health", hint: "A connected product stops answering Admin, or something in its setup goes missing.", offers, defaults },
  ai: { id: "ai", label: "AI gateway", hint: "A product's AI calls are refused: a limit reached or a vendor key missing.", offers, defaults },
  security: { id: "security", label: "Connections and keys", hint: "An assistant is connected to the foxden gateway, or a key or client is made for an agent.", offers, defaults },
  delivery: { id: "delivery", label: "Event deliveries", hint: "An agent event endpoint keeps failing and Admin gives up on a delivery.", offers, defaults },
  waiting: { id: "waiting", label: "Assistants waiting for you", hint: "An assistant wants to send something outside the company, and it waits for your OK.", offers, defaults },
  schedule: { id: "schedule", label: "Scheduled tasks", hint: "Something your assistant runs on a schedule was paused, or did not work.", offers, defaults },
} as const satisfies Record<string, TopicSpec>;

export type TopicId = keyof typeof TOPIC;

export const TOPICS: readonly TopicSpec[] = [TOPIC.waiting, TOPIC.schedule, TOPIC.access, TOPIC.health, TOPIC.ai, TOPIC.security, TOPIC.delivery];

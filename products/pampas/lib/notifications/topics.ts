import type { TopicSpec } from "@codefox/shared/notifications/preferences.ts";
import type { NotificationEvent } from "@/lib/db/schema";

/**
 * What a person can choose to hear about, one topic per kind of news the bell
 * carries (`lib/notifications/service.ts`). The words are what the suite's
 * settings modal draws; the choices are kept per person in
 * `notification_preferences` (migration 0018) by the shared preference store.
 *
 * Every topic starts in the feed and off by email, so a deploy sends nobody
 * mail they did not ask for. Pampas has no per-person digest (a form's digest
 * is one of its destinations, not a person's setting), so email is at once or
 * never.
 */
export const TOPICS = [
  {
    id: "responses",
    label: "New responses",
    hint: "A form takes a new response.",
    offers: ["now", "off"],
    defaults: { inbox: true, email: "off" },
  },
  {
    id: "completions",
    label: "Invited people",
    hint: "Someone you invited completes a form.",
    offers: ["now", "off"],
    defaults: { inbox: true, email: "off" },
  },
  {
    id: "spam",
    label: "Suspected spam",
    hint: "A response is held as suspected spam, or a form gets busy enough to ask for a captcha.",
    offers: ["now", "off"],
    defaults: { inbox: true, email: "off" },
  },
  {
    id: "closing",
    label: "Forms that fill up",
    hint: "A form reaches its response limit and stops taking responses.",
    offers: ["now", "off"],
    defaults: { inbox: true, email: "off" },
  },
  {
    id: "deliveries",
    label: "Failed deliveries",
    hint: "A destination gives up on delivering a response.",
    offers: ["now", "off"],
    defaults: { inbox: true, email: "off" },
  },
] as const satisfies readonly TopicSpec[];

export type TopicId = (typeof TOPICS)[number]["id"];

const TOPIC_OF: Record<NotificationEvent, TopicId> = {
  "response.submitted": "responses",
  "recipient.completed": "completions",
  "response.spam": "spam",
  "delivery.failed": "deliveries",
  "form.full": "closing",
  "form.busy": "spam",
};

/** The topic a feed event falls under. */
export function topicFor(event: NotificationEvent): TopicSpec {
  const id = TOPIC_OF[event];
  return TOPICS.find((t) => t.id === id)!;
}

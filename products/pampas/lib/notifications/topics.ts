import type { TopicSpec } from "@codefox/shared/notifications/inbox.ts";

/** Every topic starts off by email, so a deploy sends nobody mail they did not ask for. */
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
    hint: "A destination gives up on delivering a response, or a reminder cannot be emailed.",
    offers: ["now", "off"],
    defaults: { inbox: true, email: "off" },
  },
] as const satisfies readonly TopicSpec[];

export type TopicId = (typeof TOPICS)[number]["id"];

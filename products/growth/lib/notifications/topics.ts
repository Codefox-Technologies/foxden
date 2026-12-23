import type { TopicSpec } from "@codefox/shared/notifications/inbox.ts";
import type { Area } from "@/lib/areas";
import { feedbackTopics } from "@/lib/feedback/topics";
import { journeysTopics } from "@/lib/journeys/topics";
import { pagesTopics } from "@/lib/pages/topics";
import { socialTopics } from "@/lib/social/topics";
import { studioTopics } from "@/lib/studio/topics";
import { listeningTopics } from "@/lib/listening/topics";
import { revenueTopics } from "@/lib/revenue/topics";
import { blogTopics } from "@/lib/blog/topics";
import { paidTopics } from "@/lib/paid/topics";
import { emailsTopics } from "@/lib/emails/topics";
import { deliveryTopics } from "@/lib/delivery/topics";
import { analyticsTopics } from "@/lib/analytics/topics";
import { scoringTopics } from "@/lib/scoring/topics";
import { outboundTopics } from "@/lib/outbound/topics";
import { complianceTopics } from "@/lib/compliance/topics";
import { languagesTopics } from "@/lib/languages/topics";
import { reportsTopics } from "@/lib/reports/topics";

/**
 * Shared by the areas, so a person's choices stay a short list. A topic is offered once an area that
 * writes it is in.
 */
const offers = ["off"] as const;
const defaults = { inbox: true, email: "off" } as const;

export const AREA_TOPICS = {
  asks: { id: "asks", label: "Waiting for you", hint: "Something an assistant asked to send or publish waits for a person.", offers, defaults },
  answers: { id: "answers", label: "Your asks", hint: "A person released, or sent back, what you asked to send or publish.", offers, defaults },
  trouble: { id: "trouble", label: "Paused or failing", hint: "A send, a journey or a post paused or failed, or an account or a domain stopped working.", offers, defaults },
  drafts: { id: "drafts", label: "Drafts ready for you", hint: "A draft the studio or a feed made for you is ready to read.", offers, defaults },
  feedback: { id: "feedback", label: "Customer feedback", hint: "A low score or a withdrawn testimonial.", offers, defaults },
  // In the bell alone: an email needs a deliver built through composeEmail and finishMail.
  heard: { id: "heard", label: "Mentions", hint: "Comments and mentions given to you, and your posts doing much better than usual.", offers, defaults },
  mentions: { id: "mentions", label: "Mentions of you", hint: "Someone mentioned you in a note on a post, or noted on one you made.", offers, defaults },
  journey_alerts: { id: "journey_alerts", label: "Journey steps that tell you", hint: "A journey step that names you was reached.", offers, defaults },
  // Outreach's replies go to the mailbox's owner. Both in the bell alone.
  traffic: { id: "traffic", label: "Website traffic", hint: "Visits jumped well past the usual for the hour.", offers, defaults },
  replies: { id: "replies", label: "Replies to your outreach", hint: "Someone replied to an email from your outreach mailbox, or a person gave you a reply.", offers, defaults },
} as const satisfies Record<string, TopicSpec>;

export type AreaTopicId = keyof typeof AREA_TOPICS;

export const AREA_TOPIC_USE: Readonly<Record<Area, readonly AreaTopicId[]>> = {
  journeys: journeysTopics,
  pages: pagesTopics,
  studio: studioTopics,
  social: socialTopics,
  feedback: feedbackTopics,
  listening: listeningTopics,
  revenue: revenueTopics,
  blog: blogTopics,
  paid: paidTopics,
  emails: emailsTopics,
  delivery: deliveryTopics,
  analytics: analyticsTopics,
  scoring: scoringTopics,
  outbound: outboundTopics,
  compliance: complianceTopics,
  languages: languagesTopics,
  reports: reportsTopics,
  plans: [],
};

/** In the one order the bell's settings draw them. */
export function areaTopics(): TopicSpec[] {
  const used = new Set(Object.values(AREA_TOPIC_USE).flat());
  return (Object.keys(AREA_TOPICS) as AreaTopicId[]).filter((id) => used.has(id)).map((id) => AREA_TOPICS[id]);
}

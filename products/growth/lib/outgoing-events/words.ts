import { HEAD } from "@/lib/brand/head";

/**
 * Outgoing events' words. Client-safe: it imports nothing that runs on the server. A channel's line for each event is
 * the catalogue's.
 */

export type EventGroup = "people" | "forms" | "email" | "journeys" | "publishing" | "feedback" | "outreach";

export const EVENT_GROUPS: readonly EventGroup[] = ["people", "forms", "email", "journeys", "publishing", "feedback", "outreach"];

export const GROUP_WORDS: Readonly<Record<EventGroup, string>> = {
  people: "People",
  forms: "Forms and guides",
  email: "Email",
  journeys: "Journeys",
  publishing: "Publishing",
  feedback: "Feedback",
  outreach: "Outreach",
};

/** Neither names a person. */
export const EVENT_WORDS: Readonly<Record<string, { label: string; about: string }>> = {
  "growth.contact.created": { label: "A contact was added", about: "A contact was added on a screen, by a tool, or by a sign-up. Not for each row of an import, nor for contacts Fennec mirrors." },
  "growth.contact.subscribed": { label: "Someone subscribed", about: "Someone subscribed to a topic, or confirmed their sign-up by email. Not for an import." },
  "growth.contact.unsubscribed": { label: "Someone unsubscribed", about: "Someone left a topic: by an email's link, on the preferences page, or a person or a tool took them off." },
  "growth.contact.suppressed": { label: "An address went on the do-not-mail list", about: "An address went on the do-not-mail list: it bounced, was marked as spam, was unsubscribed from everything, or a person put it there." },
  "growth.contact.erased": { label: "A contact was erased", about: `A contact was erased. The post carries only their ${HEAD.name} id, so a receiver can delete its own copy.` },
  "growth.form.signed_up": { label: "A form sign-up", about: "Someone signed up on a form, confirmed at once or waiting to confirm by email. Never their answers." },
  "growth.import.finished": { label: "An import finished", about: "A CSV or Mailchimp import finished, with how many contacts it added, updated and skipped. One post, never one a row." },
  "growth.guide.requested": { label: "Someone asked for a guide", about: "Someone asked for a guide (a download behind a form). Not for a request the guide's trap caught." },
  "growth.campaign.sent": { label: "An email finished sending", about: "An email was handed to the mail service for everyone it was for, with how many." },
  "growth.email.bounced": { label: "An email bounced", about: "A message from an email or a journey bounced, hard or soft. Webhooks only." },
  "growth.email.complained": { label: "Someone marked an email as spam", about: "Someone marked a message from an email or a journey as spam." },
  "growth.email.clicked": { label: "Someone clicked a link in an email", about: "Someone clicked a link in a sent email: the first click on each link, and never a mail scanner's. Webhooks only." },
  "growth.journey.entered": { label: "Someone entered a journey", about: "Someone entered a journey. Webhooks only." },
  "growth.journey.finished": { label: "Someone finished a journey", about: "Someone reached the end of a journey, or its goal." },
  "growth.post.published": { label: "A post was published", about: "A social post went out, with the networks it reached and its address on each. Never its words." },
  "growth.page.published": { label: "A page was published", about: "A page was published, with its version and its public address." },
  "growth.blog_post.published": { label: "A blog post went live", about: "A blog post went live, published at once or at its scheduled time." },
  "growth.survey.answered": { label: "Someone answered a survey", about: "Someone answered a survey, with their score where the question asks for one. Never what they wrote." },
  "growth.testimonial.agreed": { label: "A customer agreed to their testimonial", about: "A customer agreed to their testimonial being used: by its link, in a survey, or by signing in Corsac. Never its words or their name." },
  "growth.outreach.enrolled": { label: "Someone started on an outreach sequence", about: "Someone started on an outreach sequence, by whichever door they came. Webhooks only." },
  "growth.outreach.sent": { label: "An outreach email went", about: "An email of an outreach sequence went from its mailbox, with its step. Never its words. Webhooks only." },
  "growth.outreach.replied": { label: "Someone replied to outreach", about: "Someone replied to an outreach email, with its label once one is set. Never what they wrote." },
  "growth.outreach.stopped": { label: "Someone's outreach stopped", about: "Someone's outreach sequence stopped, with the reason. Webhooks only." },
};

export const PERSON_WORDS = {
  legend: "What each post says about a person",
  id: { label: `Their ${HEAD.name} id`, hint: `The contact's ${HEAD.name} id, and their Fennec id where they have one.` },
  idAndEmail: { label: `Their ${HEAD.name} id and email address`, hint: "The same, with their email address, so the receiver can match them to its own records." },
  copyNote: `A receiver keeps its own copy of each address. ${HEAD.name} cannot delete that copy; choose A contact was erased too, so the receiver hears when to.`,
  chosenBy: (who: string) => `chosen by ${who}, `,
  since: "since ",
} as const;

export const EVENTS_COPY = {
  title: "Events",
  blurb: `What happens in ${HEAD.name} that posts here, the moment it happens.`,
  none: "No events post here yet.",
  noneManager: "No events post here yet. Choose some with Edit events.",
  off: "Off: nothing posts here. Its events are kept for when it is on again.",
  today: (count: number, cap: number) => `${count.toLocaleString("en-GB")} ${count === 1 ? "event" : "events"} today, of ${cap.toLocaleString("en-GB")}`,
  skippedToday: (n: number) => `${n.toLocaleString("en-GB")} more ${n === 1 ? "was" : "were"} not sent today: past the day's limit.`,
  waiting: (n: number) => `While it is failing, events wait here for a day. ${n.toLocaleString("en-GB")} ${n === 1 ? "is" : "are"} waiting.`,
  oldest: "The oldest happened",
  editBlurb: "Which events post here, what each says about a person, and how many a day at most.",
  dropped: (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "event was" : "events were"} dropped while it was failing.`,
  edit: "Edit events",
  save: "Save events",
  stop: "Stop",
  stopFor: (label: string) => `Stop posting ${label} here`,
  sample: "Send a sample",
  limit: "Events a day, at most",
  limitHint: `From 1,000 to 500,000. Past it, the day's events are counted and not sent, and the people who can manage ${HEAD.name} are told once.`,
  onlyWebhook: "Only a webhook takes this",
  goesWith: (host: string) => `These go with each person's email address to ${host}.`,
  addressesOff: "Leave addresses out",
  addressesOffDone: "Addresses are left out of its events now, and out of the posts still waiting.",
  addressesOn: "Its events carry each person's email address from now.",
  saved: "Saved. Events post here from now.",
  stopped: "Stopped: that event no longer posts here.",
  todayLabel: "Today",
  pastLimit: "Past the limit",
  usedByMany: (n: number) => `Events: ${n} kinds`,
  usedBy: (labels: readonly string[]) => `Events: ${labels.join(", ")}`,
} as const;

export const EVENTS_REFUSE = {
  choose: `Only a person who can manage ${HEAD.name} chooses which events post to a destination, on its page.`,
  chooseAgent: "An agent cannot choose events or turn addresses on: a person who can manage does it, on the destination's page. A tool may stop events.",
  unknown: (type: string) => `${type} is not an event ${HEAD.name} posts: list_growth_events names them.`,
  channel: "Only a webhook takes this.",
  notChosen: "This destination does not take that event.",
  stale: "What these events carry changed since you opened this page. Look again, then save.",
  cap: "Give a number of events a day from 1,000 to 500,000.",
  tooMany: "Name 1 to 20 event types.",
} as const;

export const cappedNotice = (name: string, cap: number) =>
  `${name} has had ${cap.toLocaleString("en-GB")} events today, its limit. The rest of today's are not sent. Raise its limit on its page, or choose fewer events.`;

export const SEE_IT = `See it in ${HEAD.name}`;

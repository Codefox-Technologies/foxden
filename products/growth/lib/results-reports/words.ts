import { HEAD } from "@/lib/brand/head";
import { waitingWords } from "@/lib/outward/words";

export const REPORT_SECTIONS = ["traffic", "pages", "sources", "countries", "goals", "revenue"] as const;
export type ReportSection = (typeof REPORT_SECTIONS)[number];

export const REPORT_SECTION_WORDS: Readonly<Record<ReportSection, string>> = {
  traffic: "Traffic",
  pages: "Top pages",
  sources: "Sources and campaigns",
  countries: "Countries",
  goals: "Actions",
  revenue: "Revenue",
};
// On a screen a waiting mail says `waitingWords(decidesReport(...))` instead.
export const REPORT_STATE_WORDS: Readonly<Record<string, string>> = { on: "On", waiting: waitingWords(true), paused: "Paused", archived: "Archived" };

export const REPORT_LIMITS = { name: 80, note: 500, addresses: 10, recipients: 50 } as const;

export const REPORT_REFUSE = {
  name: "A mail's name is 1 to 80 characters.",
  sections: `Choose what it holds: one or more of ${REPORT_SECTIONS.join(", ")}.`,
  frequency: "Say how often: weekly or monthly.",
  weekday: "The weekday is 1 (Monday) to 7 (Sunday).",
  hour: "The hour is 0 to 23, in the company's time zone.",
  site: (id: string) => `There is no tracked site ${id}. list_tracked_sites names each one.`,
  viewSite: "This mail keeps the filters it was made with, so its site cannot change: make a new mail.",
  sender: (id: string) => `There is no sender ${id}. list_senders names each one.`,
  noMail: "Set up delivery in Settings, Sending or choose an active channel. Only active channels receive reports while email is off.",
  noChannel: "Turn on a channel in Settings, Connections before scheduling this report.",
  noSender: `${HEAD.name} has no sender yet: add one in Settings, Sending, first.`,
  share: (id: string) => `There is no live shared link ${id}. list_results_shares names each one.`,
  member: (id: string) => `There is no person ${id} who can use ${HEAD.name}.`,
  address: (a: string) => `${a} is not an email address.`,
  addressManager: `Only a person who can manage ${HEAD.name} sends the mail to an outside address.`,
  addresses: "A mail goes to at most 10 outside addresses.",
  stopped: (a: string) => `${a} asked to stop these emails. A person can add the address again, once they have asked.`,
  memberStopped: (id: string) => `${id} stopped these emails. A person can add them again, once they have asked.`,
  destination: (id: string) => `There is no destination ${id}. list_destinations names each one.`,
  recipients: "Add someone to send it to: a person, an address or a channel.",
  tooMany: "A mail goes to at most 50 recipients.",
  notFound: (id: string) => `There is no Results mail ${id}. list_results_reports names each one.`,
  archived: "This mail is archived: make a new one.",
  stale: "This changed after you opened it. Read it again.",
  notWaiting: "This mail does not wait for a person.",
  decide: `Only a person who can manage ${HEAD.name} releases a mail with revenue or with outside addresses.`,
  widen: `Only a person who can manage ${HEAD.name} adds to a mail with revenue or with outside addresses.`,
  agent: "An assistant never releases what it asked for, and never resumes a mail: a person does.",
  note: "Keep the note under 500 characters.",
  notPaused: "This mail is not paused.",
  notReleased: "This mail was never released: it waits for a person who can decide it, under Waiting for you.",
  resume: `Only a person who can manage ${HEAD.name} resumes a mail with revenue or with outside addresses.`,
  preview: "A preview goes to your own address only, and you need one.",
} as const;

export const REPORT_WORDS = {
  line: "Results by email: a mail of the figures on a schedule, to your team, outside addresses or a channel.",
  revenueAside: "Credit is a model, not a fact.",
  geo: "IP Geolocation by DB-IP, db-ip.com",
  why: (when: string, by: string) => `You get this ${when} because ${by} added you.`,
  stop: "Stop these emails",
  open: `Open in ${HEAD.name}`,
  openShare: "Open the full page",
  notSent: "not sent: no mail service",
  paused: (name: string) => `${name} paused itself: everyone it went to has stopped it.`,
} as const;

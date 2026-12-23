import { count, figure } from "@/lib/audience/words";
import { HEAD } from "@/lib/brand/head";
import type { DomainStatus } from "@/lib/db/schema";
import type { RecordState } from "./dns";

export const MAIL_REFUSE = {
  domains: `Only a person who can manage ${HEAD.name} can add or remove a sending domain.`,
  senders: `Only a person who can manage ${HEAD.name} can add or change a sender.`,
  limit: `Only a person who can manage ${HEAD.name} can change the daily limit.`,
  testsPerHour: "You have sent 20 tests in the last hour, the most one person may. Try again in a little while.",
  senderInUse: (sender: string, uses: string) =>
    `${uses} will send from ${sender}, as a person let it go or is asked to, so a tool cannot change it while assistants wait for a person. A person can change it on Settings, Sending, which names what the change reaches.`,
} as const;

export function senderUsesWords(uses: { journeys: string[]; campaigns: string[] }): string | null {
  const named = [...uses.journeys.map((n) => `the journey "${n}"`), ...uses.campaigns.map((n) => `the email "${n}"`)];
  if (named.length === 0) return null;
  const shown = named.length > 3 ? [...named.slice(0, 3), `${named.length - 3} more`] : named;
  const line = shown.length === 1 ? shown[0]! : `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** Mail to more than this many people goes only from a domain that passes its checks. */
export const UNCHECKED_RECIPIENTS = 100;

export const DAILY_LIMIT = { min: 1, max: 1_000_000, default: 2_000 } as const;

/**
 * Sign-up confirmations a day: their own allowance, so a flood of sign-ups never holds a campaign. 300 leaves room
 * for a good week and stops a flood long before it hurts the domain.
 */
export const CONFIRMATION_LIMIT = { min: 1, max: 1_000_000, default: 300 } as const;

/** Test sends one person may make in an hour: enough to work on an email, too few to use up the day's limit. */
export const TEST_SENDS_PER_HOUR = 20;

export const LIMITS = { name: 80, domain: 253, selector: 63 } as const;

export const SUBDOMAIN_ADVICE =
  "Send marketing mail from a subdomain of your company's, such as news.example.com, so that its reputation stays apart from the mail your people and your apps send.";

export const DOMAIN_STATUS_COPY: Readonly<Record<DomainStatus, { label: string; tone: "success" | "warning" | "neutral" }>> = {
  passing: { label: "Passing", tone: "success" },
  failing: { label: "Not passing", tone: "warning" },
  unchecked: { label: "Not checked yet", tone: "neutral" },
};

export const RECORD_STATE_COPY: Readonly<Record<RecordState, { label: string; tone: "success" | "warning" | "neutral" }>> = {
  pass: { label: "Found", tone: "success" },
  fail: { label: "Missing", tone: "warning" },
  unknown: { label: "Not confirmed", tone: "neutral" },
};

export const RECORD_ABOUT = {
  spf: { label: "SPF", about: "Says which servers may send mail for the domain." },
  dkim: { label: "DKIM", about: "The key each message is signed with, so a mailbox can tell it is really yours." },
  dmarc: { label: "DMARC", about: "Tells mailboxes what to do with mail that fails the other two, and needs one of them to line up." },
} as const;

export const PROVIDER_COPY = {
  resend: "Resend",
  smtp: "Your own mail server",
  captured: "A test mailbox on this server (nothing leaves it)",
  none: "None",
} as const;

export const messages = (n: number): string => count(n, "message", "messages");

function daysWords(days: readonly number[]): string {
  const say = (n: number, when: string) => (n === 0 ? `nothing ${when}` : `${figure(n)} ${when}`);
  const first = say(days[0] ?? 0, "today");
  if (days.length === 1) return first;
  const second = say(days[1]!, "tomorrow");
  if (days.length === 2) return `${first} and ${second}`;
  const three = `${first}, ${second}, then ${figure(days[2]!)}`;
  return days.length === 3 ? three : `${three}, and ${count(days.length - 3, "more day", "more days")}`;
}

export const spreadWords = (spread: { domain: string; days: readonly number[] }): string =>
  `It goes from a new domain, ${spread.domain}, so it spreads over ${count(spread.days.length, "day", "days")}: ${daysWords(spread.days)}.`;

export const domainWaitWords = (domain: string, cap: number): string => `: ${domain} is on its slow start, and today's ${messages(cap)} from it have gone.`;

export const domainLimitReached = (domain: string, cap: number): string =>
  `${domain} is on its slow start, and today's ${messages(cap)} from it have gone. More can go from midnight UTC; Settings, Sending, Arrival says how its limit rises.`;

export function rampStateWords(a: { rampOn: boolean; cap: number | null; workspaceLimit: number; week: number; nextWeekCap: number | null }): string {
  if (!a.rampOn || a.cap === null) return `No slow start: only the workspace's daily limit of ${messages(a.workspaceLimit)} applies.`;
  if (a.cap >= a.workspaceLimit) return `Slow start done: the workspace's daily limit of ${messages(a.workspaceLimit)} applies.`;
  return `Slow start, week ${figure(a.week)}: ${messages(a.cap)} a day${a.nextWeekCap !== null ? `, ${figure(a.nextWeekCap)} next week if this one goes well` : ""}, doubling each healthy week up to the workspace's ${figure(a.workspaceLimit)}.`;
}

export const RAMP_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} can turn a domain's slow start on or off.`,
  offByTool: `While what assistants ask waits for a person, a tool cannot turn off a domain's slow start: a person chooses it on Settings, Sending, Arrival.`,
  notFound: "No sending domain has that id: Settings, Sending, names them.",
} as const;

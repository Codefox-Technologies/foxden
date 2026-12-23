import { count, figure } from "@/lib/audience/words";
import { HEAD } from "@/lib/brand/head";

export type ArrivalVerdict = "ready" | "slowly" | "fix";

export const VERDICT_WORDS: Readonly<Record<ArrivalVerdict, { label: string; tone: "success" | "warning" | "danger"; notice: "success" | "warning" | "danger" }>> = {
  ready: { label: "Ready", tone: "success", notice: "success" },
  slowly: { label: "Take it slowly", tone: "warning", notice: "warning" },
  fix: { label: "Fix this first", tone: "danger", notice: "danger" },
};

/** A percentage of a whole, to two places at most: "0.25%". */
export const share = (part: number, whole: number): string => (whole > 0 ? `${Number(((part / whole) * 100).toFixed(2))}%` : "0%");

/** Basis points: 30 is "0.3%". */
export const lineWords = (bp: number): string => `${Number((bp / 100).toFixed(2))}%`;

export const REASON_WORDS = {
  recordFails: (label: string) => `Its ${label} record fails: add the record below at your DNS provider.`,
  unchecked: "It has not been checked yet: check it on Settings, Sending.",
  complaintsNever: (rate: string) => `${rate} of last week's mail was marked as spam: Google's line is never to reach 0.3%. Send only to people who asked, and make leaving easy.`,
  complaintsHigh: (rate: string) => `${rate} of last week's mail was marked as spam: Google asks for under 0.1%.`,
  bouncesHigh: (rate: string, line: string) => `${rate} of last week's mail bounced hard, past your line of ${line}: clean the list before sending more.`,
  dmarcFailing: (failed: number, messages: number) => `${share(failed, messages)} of the mail reported as sent from it failed DMARC last week: find the addresses below and set them up, or stop them.`,
  slowStart: (words: string) => words,
  noReportYet: "No DMARC report has arrived yet, so nobody has said how its mail fares.",
  noReportWeek: "No DMARC report came in the last seven days.",
  noMailbox: "No bounce mailbox is set up, so DMARC reports have nowhere to come.",
  ready: "Its records pass, its mail is reported passing DMARC, and last week's bounces and complaints are under the lines.",
} as const;

export function dmarcWeekWords(w: { reports: number; messages: number; passed: number; failed: number; unknownSources: number }, domain: string): string {
  if (w.reports === 0) return REASON_WORDS.noReportWeek;
  const reported = `${count(w.messages, "message", "messages")} sent as ${domain} ${w.messages === 1 ? "was" : "were"} reported in the last seven days`;
  if (w.failed === 0) return `${reported}, and all passed.`;
  return `${reported}: ${figure(w.passed)} passed, and ${figure(w.failed)} failed, from ${count(w.unknownSources, "address", "addresses")} not set up to send for it.`;
}

export function bouncesWeekWords(w: { handed: number; hardBounces: number; complaints: number }, bounceBp: number, sample: number): string {
  if (w.handed === 0) return "Nothing went from it in the last seven days.";
  const handed = `${count(w.handed, "message", "messages")} went from it in the last seven days`;
  if (w.handed < sample) return `${handed}: too few to judge, ${figure(w.hardBounces)} bounced hard and ${figure(w.complaints)} ${w.complaints === 1 ? "was" : "were"} marked as spam.`;
  return `${handed}: ${share(w.hardBounces, w.handed)} bounced hard (your line is ${lineWords(bounceBp)}) and ${share(w.complaints, w.handed)} were marked as spam (Google asks for under 0.1%, and never 0.3%).`;
}

export const REPORTS_WORDS = {
  none: `No bounce mailbox is set up, so DMARC reports have nowhere to come: set one up on Settings, Sending, Bounce mailbox, and ${HEAD.name} reads them.`,
  coming: (address: string) => `DMARC reports come to ${address}, and ${HEAD.name} reads them from there.`,
  inAdd: (address: string) => `The DMARC record to add sends its reports to ${address}, where ${HEAD.name} reads them.`,
  change: (address: string) => `Its DMARC record does not send reports to ${address}. Change it to this, and ${HEAD.name} reads them from there.`,
  fixFirst: "Once its DMARC record passes, its reports can come to the bounce mailbox.",
  authorise: (reportDomain: string, domain: string) => `${reportDomain} is another domain, so it has to say it takes reports for ${domain}: add this record at ${reportDomain}'s DNS provider.`,
} as const;

export const ARRIVAL_PAGE_WORDS = {
  failingCaption: (domain: string) => `Addresses that failed DMARC as ${domain}`,
  address: "Address",
  messages: "Messages",
} as const;

export const RAMP_SWITCH_WORDS = {
  label: "Slow start",
  description: "On: a new domain sends 200 messages a day in its first week, doubling each week that goes well, up to the workspace's daily limit. Off: only the daily limit applies.",
  title: (domain: string) => `Slow start for ${domain}`,
  dialog: "Mailbox providers trust a new domain slowly. Turning it on again starts from the first week.",
  on: (domain: string) => `Slow start on for ${domain}: it starts again from 200 a day.`,
  off: (domain: string) => `Slow start off for ${domain}: only the daily limit applies.`,
  same: "Nothing changed.",
  failed: "The slow start could not be changed. Try again.",
} as const;

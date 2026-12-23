import { count, figure } from "@/lib/audience/words";
import { HEAD } from "@/lib/brand/head";
import { HOLD_REFUSE as OUTWARD_HOLD_REFUSE, waitingWords } from "@/lib/outward/words";
import type { CampaignState, PauseReason, RecipientState, SkipReason, TestPhase } from "@/lib/db/schema";

type Tone = "neutral" | "quiet" | "accent" | "info" | "success" | "warning" | "danger";

export const CAMPAIGN_REFUSE = {
  send: `Only a person who can manage ${HEAD.name} can send an email or schedule one. Anyone can write one and send themselves a test.`,
  control: `Only a person who can manage ${HEAD.name} can resume or cancel an email. Anyone can pause one that is sending.`,
  notFound: "No email has that id: list_campaigns, or the Emails page, names them.",
  postNotLive: "That post is not live on the blog: an email starts from a live post (list_blog_posts names them).",
  notDraft: "This email has started, so it can no longer be changed. Duplicate it to send something like it again.",
  /** A change that carried `updated_at` (from get_campaign) and found the campaign changed since. */
  stale: "This email changed since you read it. Read it again, and make the change on what it says now.",
  pick: `Only a person who can manage ${HEAD.name} can pick the subject the rest of the audience gets.`,
} as const;

export const CAMPAIGN_LIMITS = { name: 120, subject: 200, search: 200, note: 1000, reason: 500 } as const;

export { HOLD_COPY } from "@/lib/outward/words";

export const HOLD_REFUSE = {
  ...OUTWARD_HOLD_REFUSE,
  release: `Only a person who can manage ${HEAD.name} can release an email an agent asked to send, or send it back.`,
  onItsPage: "This email is waiting for a person: release it or send it back on its page.",
  alreadyAsked: "This email is already waiting for a person to release it. A change to it sends it back to draft.",
  scheduled: `A person scheduled this email: only a person who can manage ${HEAD.name} changes its time or sends it now, on its page.`,
  pick: "While sends asked for through a tool wait for a person, a person picks the subject the rest of the audience gets, on the email's page.",
  resume: "While asks through a tool wait for a person, a person resumes a send on its page.",
  notWaiting: "This email is not waiting for anyone. Look at it again.",
  reason: "Say why it goes back, in a sentence the agent can act on.",
  reasonLong: `Keep the reason under ${CAMPAIGN_LIMITS.reason} characters.`,
  noteLong: "Keep the note under 1,000 characters.",
} as const;

export const UNTITLED_CAMPAIGN = "Untitled email";

export const CAMPAIGN_STATE_COPY: Readonly<Record<CampaignState, { label: string; tone: Tone }>> = {
  draft: { label: "Draft", tone: "neutral" },
  waiting: { label: waitingWords(false), tone: "warning" },
  scheduled: { label: "Scheduled", tone: "info" },
  sending: { label: "Sending", tone: "accent" },
  paused: { label: "Paused", tone: "warning" },
  sent: { label: "Sent", tone: "success" },
  cancelled: { label: "Cancelled", tone: "quiet" },
};

export const CAMPAIGN_STATES = Object.keys(CAMPAIGN_STATE_COPY) as CampaignState[];

export function stateChip(
  c: {
    state: CampaignState;
    waitingUntil: Date | null;
    testPhase?: TestPhase | null;
    frozen?: { subjectTest?: { pick: string } | null } | null;
    fennecWaitSince?: Date | null;
  },
  now: Date = new Date(),
): { label: string; tone: Tone } {
  if (c.state === "scheduled" && c.fennecWaitSince) return { label: "Waiting for Fennec", tone: "warning" };
  if (c.state === "sending") {
    if (c.waitingUntil && c.waitingUntil.getTime() > now.getTime()) return { label: "Waiting for tomorrow", tone: "info" };
    if (c.testPhase === "testing") return { label: "Testing subjects", tone: "accent" };
    if (c.testPhase === "waiting") return { label: c.frozen?.subjectTest?.pick === "manual" ? "A subject to pick" : "Testing subjects", tone: "info" };
  }
  return CAMPAIGN_STATE_COPY[c.state];
}

export const RECIPIENT_STATE_COPY: Readonly<Record<RecipientState, { label: string; tone: Tone }>> = {
  queued: { label: "Waiting", tone: "neutral" },
  sending: { label: "Sending", tone: "accent" },
  sent: { label: "Sent", tone: "info" },
  delivered: { label: "Delivered", tone: "success" },
  bounced: { label: "Bounced", tone: "danger" },
  complained: { label: "Marked as spam", tone: "danger" },
  skipped: { label: "Not sent", tone: "quiet" },
  failed: { label: "Failed", tone: "danger" },
};

export const RECIPIENT_STATES = Object.keys(RECIPIENT_STATE_COPY) as RecipientState[];

export const SKIP_COPY: Readonly<Record<SkipReason, string>> = {
  unsubscribed: "Unsubscribed",
  not_subscribed: "No permission on record",
  basis: "No permission on record",
  pending: "Not confirmed yet",
  suppressed: "On the do-not-mail list",
  archived: "Archived",
  topic_archived: "Topic archived",
  no_address: "No address",
  erased: "Erased",
  cancelled: "Cancelled before it went",
  capped: "Held back by the frequency cap",
};

export const SPLIT_GROUPS = [
  { key: "receive", label: "Will receive it", reasons: [] as SkipReason[] },
  { key: "unsubscribed", label: "Unsubscribed", reasons: ["unsubscribed"] as SkipReason[] },
  { key: "no_permission", label: "No permission on record", reasons: ["not_subscribed", "basis", "pending"] as SkipReason[] },
  { key: "do_not_mail", label: "On the do-not-mail list", reasons: ["suppressed"] as SkipReason[] },
  { key: "archived", label: "Archived", reasons: ["archived", "topic_archived"] as SkipReason[] },
  { key: "no_address", label: "No address", reasons: ["no_address"] as SkipReason[] },
  { key: "capped", label: "Held back by the frequency cap", reasons: ["capped"] as SkipReason[] },
] as const;

export type SplitKey = (typeof SPLIT_GROUPS)[number]["key"];

export function receiveLabel(state: CampaignState, started: boolean): string {
  if (!started) return state === "cancelled" ? "Would have received it" : SPLIT_GROUPS[0].label;
  switch (state) {
    case "sending":
      return "Sending to";
    case "paused":
      return "It is for";
    case "cancelled":
      return "Sent to before it was cancelled";
    case "sent":
      return "Sent to";
    default:
      return SPLIT_GROUPS[0].label;
  }
}

export function splitTitle(state: CampaignState, started: boolean): string {
  if (!started) return state === "cancelled" ? "Who it would have reached, counted now" : "Who it will reach, counted now";
  return state === "sending" || state === "paused" ? "The audience, fixed when it started" : "The audience, as it was sent";
}

/** A sentence the server writes does not know the reader's clock, so it says UTC. */
const momentWords = (at: Date): string =>
  `${new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(at).replace(" at ", ", ")} UTC`;

export function cappedWords(reach: { at: Date; exact: boolean; willReceive: number; heldBack: { capped?: number }; allClearAt: Date | null }, audience: number, cap: { emails: number; days: number }, later: boolean): string {
  const n = (v: number) => v.toLocaleString("en-GB");
  const when = later ? `If it goes on ${momentWords(reach.at)}` : "If it goes now";
  const often = `${cap.emails === 1 ? "1 email" : `${cap.emails} emails`} in ${cap.days === 1 ? "1 day" : `${cap.days} days`}`;
  const held = reach.heldBack.capped ?? 0;
  const clear = reach.allClearAt ? ` ${held === 1 ? "They" : "All of them"} could get it from ${momentWords(reach.allClearAt)}, if nothing else goes to them first.` : "";
  return `${when}, ${reach.exact ? "" : "about "}${n(reach.willReceive)} of the ${n(audience)} will get it. The other ${n(held)} ${held === 1 ? "is" : "are"} at the frequency cap (${often}), so it is not sent to them.${clear}`;
}

export function reachWords(reach: { exact: boolean; willReceive: number; heldBack: { capped?: number } } | null, audience: number): { count: number; who: string; rest: string } {
  const held = reach?.heldBack.capped ?? 0;
  if (!reach || !held) return { count: audience, who: people(audience), rest: "" };
  return {
    count: reach.willReceive,
    who: `${reach.exact ? "" : "about "}${reach.willReceive.toLocaleString("en-GB")} of the ${people(audience)}`,
    rest: ` The other ${held.toLocaleString("en-GB")} ${held === 1 ? "is" : "are"} at the frequency cap and ${held === 1 ? "is" : "are"} not sent it.`,
  };
}

export function splitOf(reason: SkipReason | null): SplitKey | null {
  if (reason === null) return "receive";
  return SPLIT_GROUPS.find((g) => (g.reasons as readonly string[]).includes(reason))?.key ?? null;
}

/** A percentage of basis points, as a person reads it: 500 is "5%", 30 is "0.3%". */
export const percentOf = (bp: number): string => `${Number((bp / 100).toFixed(2))}%`;

export function pauseSentence(reason: PauseReason, opts: { detail?: string | null; by?: string | null; bounceBp?: number; complaintBp?: number } = {}): string {
  switch (reason) {
    case "person":
      return opts.by ? `${opts.by} paused it.` : "A person paused it.";
    case "bounces":
      return `Hard bounces passed ${percentOf(opts.bounceBp ?? 500)} of the messages sent. Too many addresses that do not take mail harm the sending domain's name with mailboxes.`;
    case "complaints":
      return `Spam complaints passed ${percentOf(opts.complaintBp ?? 30)} of the messages sent. Mailboxes start sending a domain's mail to spam past that.`;
    case "provider":
      return `The mail service refused to take more${opts.detail ? ` ("${opts.detail}")` : ""}. Check the mail service's key and account, then resume.`;
    case "domain":
      return `${opts.detail ?? "The sending domain"} stopped passing its checks, so mail from it may reach at most 100 people. Fix its records on Settings, Sending, then resume.`;
    case "mail_off":
      return "No mail service is set up on this server any more. Set one up, then resume.";
    case "blocked":
      return `It could not start at its time: ${opts.detail ?? "something it needs is missing."}`;
  }
}

export const progressLine = (sent: number, total: number): string => `${figure(sent)} of ${figure(total)} sent`;

export const people = (n: number): string => count(n, "person", "people");

export function audienceWords(c: { audience: "topic" | "segment" | null; topicName: string | null; segmentName: string | null }): string {
  if (!c.topicName) return "Not chosen yet";
  return c.audience === "segment" && c.segmentName ? `${c.segmentName}, on ${c.topicName}` : `Everyone on ${c.topicName}`;
}

function waitWords(minutes: number): string {
  if (minutes % 1440 === 0) return `${minutes / 1440} day${minutes === 1440 ? "" : "s"}`;
  if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? "" : "s"}`;
  return `${minutes} minutes`;
}

export function testWords(test: { pick: "auto" | "manual"; waitMinutes: number; what?: string; versions?: number }, sizes: { each: number; rest: number }): string {
  const versions = test.versions === 3 ? 3 : 2;
  const subjects = !test.what || test.what === "subject";
  const each = versions === 3 ? `Each of the 3 ${subjects ? "subjects" : "versions"}` : `Each ${subjects ? "subject" : "version"}`;
  const lead = `${each} goes to ${people(sizes.each)} first`;
  const winner = !test.what || test.what === "subject" ? "the subject more people clicked" : "the version more people clicked";
  return test.pick === "auto"
    ? `${lead}; about ${waitWords(test.waitMinutes)} after they have gone, ${winner} goes to the other ${people(sizes.rest)}, without asking again.`
    : `${lead}; the other ${people(sizes.rest)} wait until a person who can manage ${HEAD.name} picks what they get.`;
}

export const SEND_HOUR_COPY = {
  legend: "How it goes",
  atOnce: "All at once",
  atOnceHint: "Everyone's copy starts going when it is released, at this server's pace.",
  personHour: "Across the hours they open",
  personHourHint: "Each person's copy goes at the hour they usually open, inside the window after it is released.",
  window: "Within",
  honesty: "From each person's own opens. Opens are counted as at least one open; a mail app that opens for them can move an hour.",
  fewOpens: "People with fewer than 3 opens go at the hour your audience opens most.",
  noOpens: "Nobody has opened an email yet, so everyone without an hour of their own goes when it is released.",
  withTest: "A test of versions and sending across the hours they open do not go together: a test's halves must go at the same time. Choose one.",
  journey: "A journey's email goes when each person reaches it; sending across the hours is for emails.",
  timing: 'timing is "at_once" or "person_hour".',
  windowHours: "window_hours is 6, 12 or 24.",
  whenItWent: "When it went",
  ownHour: "At their own hour",
  audienceHour: "At the audience's hour",
} as const;

/** The release's line about the spread (the Send dialogs, the ask card, `get_campaign`), or null for all at once. */
export const sendHourLine = (windowHours: number | null): string | null => (windowHours ? `It goes across the hours its people usually open, within ${windowHours} hours of its release.` : null);

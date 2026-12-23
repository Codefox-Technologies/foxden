import { ROLE_COPY } from "@codefox/shared/access/copy.ts";
import { isRole } from "@codefox/shared/access/membership.ts";
import type { Area } from "@/lib/areas";
import { HEAD } from "@/lib/brand/head";
import { feedbackWords } from "./words/feedback";
import { journeysWords } from "./words/journeys";
import { pagesWords } from "./words/pages";
import { socialWords } from "./words/social";
import { studioWords } from "./words/studio";
import { listeningWords } from "./words/listening";
import { revenueWords } from "./words/revenue";
import { blogWords } from "./words/blog";
import { paidWords } from "./words/paid";
import { emailsWords } from "./words/emails";
import { deliveryWords } from "./words/delivery";
import { analyticsWords } from "./words/analytics";
import { scoringWords } from "./words/scoring";
import { outboundWords } from "./words/outbound";
import { complianceWords } from "./words/compliance";
import { reportsWords } from "./words/reports";
import { plansWords } from "./words/plans";
import { outgoingEventsWords } from "./words/outgoing-events";
import { watchingWords } from "./words/watching";
import { languagesWords } from "./words/languages";

/**
 * What the activity log says for each action key. `meta` carries only level words, said in the suite's words
 * (`ROLE_COPY`), never as stored. A key this list does not know says what was done, without inventing a sentence.
 */
export interface ActivityLine {
  action: string;
  target: string | null;
  meta: Record<string, string | number | boolean | null>;
}

export type AreaWords = Readonly<Record<string, (line: ActivityLine) => string>>;

export const AREA_WORDS: Readonly<Record<Area, AreaWords>> = {
  journeys: journeysWords,
  pages: pagesWords,
  studio: studioWords,
  social: socialWords,
  feedback: feedbackWords,
  listening: listeningWords,
  revenue: revenueWords,
  blog: blogWords,
  paid: paidWords,
  emails: emailsWords,
  delivery: deliveryWords,
  analytics: analyticsWords,
  scoring: scoringWords,
  outbound: outboundWords,
  compliance: complianceWords,
  languages: languagesWords,
  reports: reportsWords,
  plans: plansWords,
};
/** Watched pages are gone, but their old entries still read. */
export const PIECE_WORDS: Readonly<Record<"outgoing-events" | "watching", AreaWords>> = { "outgoing-events": outgoingEventsWords, watching: watchingWords };
const areaWords: AreaWords = Object.assign({}, ...Object.values(AREA_WORDS), ...Object.values(PIECE_WORDS));

const counted = (one: string, many: string) => (n: unknown): string =>
  typeof n === "number" && n !== 1 ? `${n} ${many}` : `a ${one}`;
const contacts = counted("contact", "contacts");
const rows = (n: unknown): string => (typeof n === "number" ? `${n} ${n === 1 ? "row" : "rows"}` : "a list");
const addresses = (n: unknown): string => (typeof n === "number" && n !== 1 ? `${n} addresses` : "an address");
const messages = (n: number): string => `${n} ${n === 1 ? "message" : "messages"} a day`;
const people = (n: number): string => (n === 1 ? "1 person" : `${n} people`);

const destinationKind = (kind: unknown): string => (kind === "slack" ? "a Slack channel" : kind === "teams" ? "a Teams channel" : kind === "webhook" ? "a webhook" : "a destination");

const level = (word: unknown): string => (isRole(word) ? `"${ROLE_COPY[word].label}"` : "another level");

export function activitySentence(line: ActivityLine): string {
  return Object.hasOwn(areaWords, line.action) ? areaWords[line.action]!(line) : releaseOneSentence(line);
}

export function activityWhat(line: ActivityLine): string {
  const sentence = activitySentence(line);
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

export function releaseOneSentence({ action, target, meta }: ActivityLine): string {
  const who = target ?? "someone";
  switch (action) {
    case "user.first_manager":
      return `became the first person who can manage ${HEAD.name}`;
    case "user.joined":
      return `joined ${HEAD.name}`;
    case "user.agent_added":
      return `added the agent ${who}`;
    case "user.role_changed":
      return `changed ${who}'s level to ${level(meta.to)}`;
    case "invite.created":
      return `invited someone at ${level(meta.role)}`;
    case "invite.revoked":
      return "withdrew an invitation";
    case "invite.accepted":
      return "accepted an invitation";
    case "company.renamed":
      return "renamed the company";
    case "home.connections_checked":
      return "checked connections on Home";
    case "home.tracks_changed":
      return "changed the first steps on Home";
    case "contact.created":
      return "added a contact";
    case "fennec.person_added":
      return "added a contact to Fennec as a lead";
    case "contact.updated":
      return "changed a contact";
    case "contact.archived":
      return `archived ${contacts(meta.count)}`;
    case "contact.restored":
      return `restored ${contacts(meta.count)}`;
    case "contact.tagged":
      return `tagged ${contacts(meta.count)}`;
    case "contact.untagged":
      return `took a tag off ${contacts(meta.count)}`;
    case "contact.erased":
      return `${meta.fennec === "gone" ? "erased a contact Fennec no longer has" : "erased a contact"}${meta.kept ? ", keeping its address on the do-not-mail list" : ""}`;
    case "contact.unconfirmed_removed":
      return `removed ${contacts(meta.count)} whose sign-up was never confirmed and that held nothing else`;
    case "contact.exported":
      return `exported ${contacts(meta.count)}`;
    case "subscription.subscribed":
      return `subscribed ${contacts(meta.count)} to a topic`;
    case "subscription.unsubscribed":
      return `unsubscribed ${contacts(meta.count)} from a topic`;
    case "topic.created":
      return "added a topic";
    case "topic.updated":
      return typeof meta.rule === "string" ? "changed who a topic reaches" : "changed a topic";
    case "topic.archived":
      return "archived a topic";
    case "topic.restored":
      return "brought back an archived topic";
    case "suppression.added":
      return "put an address on the do-not-mail list";
    case "suppression.removed":
      return "took an address off the do-not-mail list";
    case "import.started":
      return `started an import of ${rows(meta.rows)}`;
    case "import.finished":
      return `finished an import of ${rows(meta.rows)}`;
    case "import.failed":
      return "stopped an import that failed";
    case "import.discarded":
      return "discarded an import before it started";
    case "import.draft_expired":
      return "threw away an import nobody started within a week";
    case "domain.added":
      return "added a sending domain";
    case "domain.checked":
      return meta.status === "passing" ? "checked a sending domain, which passes" : "checked a sending domain, which does not pass yet";
    case "domain.failing":
      return "found that a sending domain stopped passing its checks";
    case "domain.removed":
      return "removed a sending domain";
    case "sender.created":
      return meta.default ? "added a sender, the default" : "added a sender";
    case "sender.updated":
      return "changed a sender";
    case "sender.made_default":
      return "made a sender the default";
    case "sender.archived":
      return "archived a sender";
    case "mail.daily_limit_changed":
      return typeof meta.limit === "number" ? `set the daily sending limit to ${messages(meta.limit)}` : "changed the daily sending limit";
    case "mail.domain_ramp_changed":
      return meta.on === true ? "turned on a sending domain's slow start, from its first week again" : "turned off a sending domain's slow start";
    case "mail.confirmation_limit_changed":
      return typeof meta.limit === "number" ? `set the daily limit for sign-up confirmations to ${messages(meta.limit)}` : "changed the daily limit for sign-up confirmations";
    case "mail.test_sent":
      return meta.outcome === "captured" ? "sent themselves a test, kept in the test mailbox" : "sent themselves a test";
    case "template.created":
      return meta.starter && meta.starter !== "blank" && meta.starter !== "document" ? "made an email template from a starter" : "made an email template";
    case "template.updated":
      return typeof meta.fields === "string" && meta.fields === "document" ? "changed an email template's design" : "changed an email template";
    case "template.duplicated":
      return "duplicated an email template";
    case "template.archived":
      return "archived an email template";
    case "template.test_sent":
      return meta.outcome === "captured" ? "sent themselves a test of an email, kept in the test mailbox" : "sent themselves a test of an email";
    case "image.uploaded":
      return "uploaded a picture for emails";
    case "image.cropped":
      return typeof meta.shape === "string" && meta.shape ? `cropped a picture to ${meta.shape}, keeping the original` : "cropped a picture, keeping the original";
    case "company.address_set":
      return meta.set === false ? "cleared the company's postal address" : "set the company's postal address";
    case "forms.confirm_default_set":
      return meta.on === true ? "made new sign-up forms confirm each address by email" : "made new sign-up forms subscribe at once (single opt-in)";
    case "company.address_rule_set":
      return meta.on === true ? "turned on refusing to send without a postal address" : "turned off refusing to send without a postal address";
    case "mail.bounced":
      return `put ${addresses(meta.count)} that bounced on the do-not-mail list`;
    case "mail.complained":
      return `put ${addresses(meta.count)} that marked a mail as spam on the do-not-mail list`;
    case "mail.sending_limits_changed":
      return typeof meta.rate === "number" ? `set emails to send ${meta.rate} ${meta.rate === 1 ? "message" : "messages"} a second` : "changed how emails send";
    case "campaign.created":
      return meta.from === "template" ? "started an email from a template" : "started an email";
    case "campaign.duplicated":
      return "duplicated an email";
    case "campaign.updated":
      return typeof meta.fields === "string" && meta.fields.split(",").every((f) => ["topicId", "audience", "segmentId"].includes(f)) ? "chose who an email goes to" : "changed an email";
    case "campaign.test_sent":
      return meta.outcome === "captured" ? "sent themselves a test of an email, kept in the test mailbox" : "sent themselves a test of an email";
    case "campaign.scheduled": {
      const what = typeof meta.recipients === "number" ? `scheduled an email to ${people(meta.recipients)}` : "scheduled an email";
      return meta.approved ? `${what} that an agent asked to send` : meta.by_agent ? `${what}, as an agent, with no person looking first` : what;
    }
    case "campaign.released": {
      const what = typeof meta.recipients === "number" ? `sent an email to ${people(meta.recipients)}` : "sent an email";
      const said = meta.approved ? `released ${what.slice(5)} that an agent asked to send` : meta.by_agent ? `${what}, as an agent, with no person looking first` : what;
      return meta.waiting_for_fennec ? `${said}; it waits for Fennec to answer before it goes` : said;
    }
    case "fennec.read_requested":
      return `asked ${HEAD.name} to read Fennec again now`;
    case "fennec.contacts_archived":
      return typeof meta.count === "number" ? `archived ${meta.count === 1 ? "1 contact" : `${meta.count} contacts`} Fennec no longer has` : "archived contacts Fennec no longer has";
    case "campaign.asked":
      return meta.at ? "asked for an email to be scheduled; it waits for a person" : "asked for an email to be sent; it waits for a person";
    case "campaign.sent_back":
      return "sent back an email an agent asked to send, with a reason";
    case "campaign.back_to_draft":
      return meta.why === "unscheduled" ? "took a scheduled email back to draft" : "changed an email that was waiting for a person, so it went back to draft";
    case "agents.hold_changed":
      return meta.on ? "made what an assistant asks to send or publish wait for a person" : "let assistants send and publish with no person looking first";
    case "form.created":
      return meta.kind === "pampas"
        ? "connected a Pampas form as a source of subscribers"
        : meta.switched_off
          ? "made a subscribe form, switched off until a person turns it on"
          : "made a subscribe form";
    case "form.turned_on":
      return "turned on a subscribe form: it takes sign-ups";
    case "form.ask_sent_back":
      return "sent back a subscribe form a tool made, with a reason; it stays switched off";
    case "form.updated":
      return meta.confirm === false ? "turned off confirmation by email on a subscribe form" : meta.confirm === true ? "turned on confirmation by email on a subscribe form" : "changed a subscribe form";
    case "form.archived":
      return "archived a subscribe form";
    case "campaign.started":
      return "started a scheduled email at its time";
    case "campaign.paused":
      return meta.reason === "person" ? "paused an email" : meta.reason === "blocked" ? "held a scheduled email that could not go at its time" : "paused an email that was sending";
    case "campaign.resumed":
      return "resumed an email";
    case "campaign.cancelled":
      return "cancelled an email";
    case "campaign.sent":
      return typeof meta.count === "number" ? `finished sending an email to ${people(meta.count)}` : "finished sending an email";
    case "segment.created":
      return typeof meta.count === "number" ? `made a segment of ${contacts(meta.count)}` : "made a segment";
    case "segment.updated":
      return meta.rules === true ? "changed who a segment holds" : "changed a segment";
    case "segment.frozen":
      return typeof meta.count === "number" ? `froze a segment's ${contacts(meta.count)} for good` : "froze a segment";
    case "segment.archived":
      return "archived a segment";
    case "segment.restored":
      return "brought back an archived segment";
    case "tracking.changed":
      if (meta.fields === "count_opens") return meta.count_opens === false ? "stopped counting opens; clicks are still counted" : "started counting opens again";
      if (meta.fields === "keep_months") return "changed how long opens and clicks are kept";
      return meta.on === false ? "turned off tracking of opens and clicks" : meta.on === true ? "turned on tracking of opens and clicks" : "changed how opens and clicks are tracked";
    case "campaign.results_exported":
      return "exported an email's results";
    case "campaign.subject_test_set":
      return "set an email to test two subjects";
    case "campaign.subject_test_removed":
      return "took the second subject off an email";
    case "campaign.subject_test_sent":
      return "sent both subjects of an email to their test groups";
    case "campaign.subject_test_decided":
      return meta.decision === "person" ? "picked the subject the rest of an email gets" : "chose the subject the rest of an email gets, from its clicks";
    case "destination.added":
      return `added ${destinationKind(meta.kind)} to post to, after a test post arrived`;
    case "destination.tested":
      return meta.arrived === true ? "sent a test post to a destination, which arrived" : "sent a test post to a destination, which did not arrive";
    case "destination.turned_off":
      return "turned off a destination: nothing is posted there";
    case "destination.turned_on":
      return meta.tried_again === true ? "tried a failing destination again, and turned it back on" : "turned on a destination";
    case "destination.secret_replaced":
      return "made a new signing secret for a webhook";
    case "destination.removed":
      return `removed ${destinationKind(meta.kind)}`;
    case "destination.failing":
      return "found that a destination refuses its posts, and stopped posting there until a person tries again";
    default:
      return `did ${action}`;
  }
}

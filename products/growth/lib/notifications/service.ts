import { and, eq, isNull, or } from "drizzle-orm";
import { createInbox, type NoticeTone, type TopicSpec } from "@codefox/shared/notifications/inbox.ts";
import { drizzleRunner } from "@codefox/shared/notifications/inbox-drizzle.ts";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { inboxNotices } from "@/lib/db/schema";
import { UNCHECKED_RECIPIENTS } from "@/lib/mail/words";
import { areaTopics } from "./topics";

/**
 * The bell: the suite's inbox (`@codefox/shared/notifications/inbox`, migration 0022), whose verbs the routes
 * (`./routes.ts`), the MCP tools and Foxden Admin's merged inbox call. A notice is written as it reads: each event's
 * sentence is rendered here when it happens, in the transaction that made it true, so the bell, Admin and a tool all
 * read the same words without knowing Growth.
 *
 * Who hears is decided where the event happens (every person who can manage Growth for a send that paused itself, the
 * person who started an import for its end); the topics below decide only whether it reaches their bell. Growth sends
 * no notification email, so every topic offers `off` and the settings say `mail: false`.
 */

const offers = ["off"] as const;
const defaults = { inbox: true, email: "off" } as const;

/** Release 1's topics. */
const RELEASE_ONE_TOPICS = [
  { id: "campaigns", label: "Emails", hint: "An email pauses itself, cannot go at its time, waits for you, or has gone.", offers, defaults },
  { id: "sending", label: "Sending domains", hint: "A sending domain stops passing its checks.", offers, defaults },
  { id: "audience", label: "Imports and contact changes", hint: "An import or a change to many contacts finishes, or stops before the end.", offers, defaults },
  { id: "forms", label: "Sign-up forms", hint: "A form's confirmation emails are held through a burst of sign-ups.", offers, defaults },
] as const satisfies readonly TopicSpec[];

type TopicId = (typeof RELEASE_ONE_TOPICS)[number]["id"];

/** What a person can choose to hear about, in the order the bell's settings draw them: release 1's, then the areas'. */
export const TOPICS: readonly TopicSpec[] = [...RELEASE_ONE_TOPICS, ...areaTopics()];

/** Each event's topic, colour and sentence, given what it is about (a snapshot of its name, so it reads the same after a rename). */
const EVENTS = {
  "domain.failing": {
    topic: "sending",
    tone: "warning",
    say: (domain: string | null) => `${domain ?? "A sending domain"} stopped passing its checks. Its senders may mail at most ${UNCHECKED_RECIPIENTS} people a send until it passes again.`,
  },
  "campaign.paused_bounces": { topic: "campaigns", tone: "warning", say: (name: string | null) => `${name ?? "An email"} paused itself: too many of its messages bounced. Look at it before you resume it.` },
  "campaign.paused_complaints": { topic: "campaigns", tone: "warning", say: (name: string | null) => `${name ?? "An email"} paused itself: too many readers marked it as spam. Look at it before you resume it.` },
  "campaign.paused_provider": { topic: "campaigns", tone: "warning", say: (name: string | null) => `${name ?? "An email"} paused: the mail service refused to take more. Check its key and account, then resume it.` },
  "campaign.paused_domain": { topic: "campaigns", tone: "warning", say: (name: string | null) => `${name ?? "An email"} paused: its sending domain stopped passing its checks.` },
  "campaign.paused_mail_off": { topic: "campaigns", tone: "warning", say: (name: string | null) => `${name ?? "An email"} paused: no mail service is set up any more.` },
  "campaign.blocked": { topic: "campaigns", tone: "warning", say: (name: string | null) => `${name ?? "A scheduled email"} could not go at its time and is waiting. Its page says why.` },
  "campaign.test_ready": { topic: "campaigns", tone: "accent", say: (name: string | null) => `${name ?? "An email"} has sent each version of its test to its test group. Pick the one the rest of the audience gets.` },
  "campaign.sent": { topic: "campaigns", tone: "success", say: (name: string | null) => `${name ?? "Your email"} has finished sending.` },
  "campaign.waiting": {
    topic: "campaigns",
    tone: "accent",
    say: (name: string | null) => `${name ?? "An email"} was asked for through a tool (an agent or an assistant). It waits for you: release it, or send it back with a reason.`,
  },
  "campaign.approved": { topic: "campaigns", tone: "success", say: (name: string | null) => `${name ?? "Your email"} was released by a person.` },
  "campaign.sent_back": { topic: "campaigns", tone: "warning", say: (name: string | null) => `${name ?? "Your email"} was sent back to draft. Its page says why.` },
  "import.finished": { topic: "audience", tone: "success", say: (name: string | null) => `Your import of ${name ?? "a list"} is done. Its page says what it came to.` },
  "import.failed": {
    topic: "audience",
    tone: "danger",
    say: (name: string | null) => `Your import of ${name ?? "a list"} stopped before the end. The contacts it had brought in stay; its page says what to do.`,
  },
  "contacts.changed": { topic: "audience", tone: "success", say: (what: string | null) => `Done: ${what ?? "the contacts you chose were changed"}.` },
  "contacts.change_failed": {
    topic: "audience",
    tone: "danger",
    say: (what: string | null) => `A change to the contacts you chose stopped before the end (${what ?? "part was done"}). The Contacts page says why.`,
  },
  "forms.mail_held": {
    topic: "forms",
    tone: "warning",
    say: (name: string | null) =>
      `${name ?? "A sign-up form"} had a burst of sign-ups and this server has no captcha, so its confirmation emails are held until the burst has passed. Sign-ups are still kept; nobody is mailed meanwhile.`,
  },
} as const satisfies Record<string, { topic: TopicId; tone: NoticeTone; say: (subject: string | null) => string }>;

/** Every event Growth tells a person of. */
export type GrowthEvent = keyof typeof EVENTS;

/** The suite's inbox for Growth: no notice is ever mailed. */
export const inbox = createInbox({ topics: TOPICS, mail: false });

/** The inbox over Growth's database, or over the transaction a notice is written in. */
export const inboxConn = (dbx: DbOrTx = getDb()) => drizzleRunner(dbx);

/**
 * An ask was answered: every manager was told it "waits for you", so the notices still unread are marked read for all of
 * them. `ask` names it by the group its notice was written under, or by where it leads.
 */
export async function settleAsks(dbx: DbOrTx, ask: { topic: string; groupKey?: string | null; href?: string }): Promise<void> {
  const same = or(ask.groupKey ? eq(inboxNotices.groupKey, ask.groupKey) : undefined, ask.href ? eq(inboxNotices.href, ask.href) : undefined);
  if (same) await dbx.update(inboxNotices).set({ readAt: new Date() }).where(and(eq(inboxNotices.topic, ask.topic), isNull(inboxNotices.readAt), same));
}

/**
 * Tells these people of one event about one thing, in the caller's transaction. Unread notices of the same event about
 * the same thing fold into one, counted (`<event>:<id>`), so a send that pauses twice before anyone looks is one notice.
 */
export async function tell(dbx: DbOrTx, to: readonly (string | null | undefined)[], event: GrowthEvent, about: { id: string; name: string | null; href: string }): Promise<void> {
  if (event === "campaign.approved" || event === "campaign.sent_back") await settleAsks(dbx, { topic: "campaigns", groupKey: `campaign.waiting:${about.id}` });
  const people = to.filter((id): id is string => Boolean(id));
  if (people.length === 0) return;
  const words = EVENTS[event];
  await inbox.notify(inboxConn(dbx), { to: people, topic: words.topic, tone: words.tone, title: words.say(about.name), href: about.href, groupKey: `${event}:${about.id}` });
}

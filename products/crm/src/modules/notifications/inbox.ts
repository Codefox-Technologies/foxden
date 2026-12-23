import { createInbox, type Inbox, type NoticeTone, type TopicSpec } from "@codefox/shared/notifications/inbox.ts";
import { drizzleRunner } from "@codefox/shared/notifications/inbox-drizzle.ts";
import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { enqueueJob } from "@/modules/jobs/service";
import { renameRecords } from "@/modules/leads/noun";
import { getSettings } from "@/modules/settings/registry";

/**
 * The bell holds every notice `notifyUsers` sends, whether or not the person's browser takes pushes. The
 * caller decides who is told; a person's own choice only narrows it: a topic switched off writes them no
 * row, and one they asked to have emailed queues one `notice.email` job in the same transaction. Pushes
 * are a channel of their own and are not touched here.
 */

/** Read off the record it opens when a caller names none. */
export const NOTICE_KINDS = ["lead", "deal", "task", "partner", "attention", "other"] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

const offers = ["now", "off"] as const;
const defaults = { inbox: true, email: "off" } as const;

/** In the order the settings draw them. By default in the bell, not emailed. */
const KINDS: Record<NoticeKind, { tone: NoticeTone; topic: TopicSpec }> = {
  lead: { tone: "accent", topic: { id: "leads", label: "Leads and contacts", hint: "A new lead arrives, an enquiry comes back, a partner refers somebody, or a rule tells you about one.", offers, defaults } },
  deal: { tone: "accent", topic: { id: "deals", label: "Deals", hint: "A client opens a document, a stage move is proposed, or a rule tells you about a deal.", offers, defaults } },
  task: { tone: "neutral", topic: { id: "tasks", label: "Tasks", hint: "A task comes due, your daily task summary, or a missed call to return.", offers, defaults } },
  partner: { tone: "accent", topic: { id: "partners", label: "Partnership leads", hint: "A partnership lead arrives.", offers, defaults } },
  // A failure an admin has to act on cannot be switched off in the bell; it can still be mailed.
  attention: { tone: "warning", topic: { id: "attention", label: "Needs attention", hint: "Something failed or needs a manager: a campaign, a prepared document, a template, sign-in attempts.", offers, defaults, inboxChoice: false } },
  // A notice that opens no record (an automation's message) always reaches the bell.
  other: { tone: "neutral", topic: { id: "other", label: "Other notices", hint: "Messages from your automations and anything that opens no record.", offers, defaults, inboxChoice: false } },
};

const BY_PATH: Array<[RegExp, NoticeKind]> = [
  [/^\/(leads|contacts)\b/, "lead"],
  [/^\/deals\b/, "deal"],
  [/^\/tasks\b/, "task"],
  [/^\/(partner-leads|partners)\b/, "partner"],
  [/^\/settings\b/, "attention"],
];

function kindOf(href: string | null | undefined): NoticeKind {
  return (href && BY_PATH.find(([path]) => path.test(href))?.[1]) || "other";
}

/** A topic whose module is switched off (`disabled_modules`) is not offered. */
const hasTopic = (id: string) => (id !== "partners" || features.module("partners"));

/**
 * The email job is queued on the same connection or transaction as the row, so no mail is sent for a
 * notice that was rolled back.
 */
export function inboxOf(dbx: DbOrTx): Inbox {
  const base = createInbox({
    topics: NOTICE_KINDS.map((k) => KINDS[k].topic),
    mail: features.email(),
    deliver: async (_conn, mails) => {
      if (!features.email()) return;
      for (const { userId, notice } of mails) {
        // A notice folded onto an unread one was already mailed when it first arrived.
        if (notice.count > 1) continue;
        await enqueueJob(dbx, "notice.email", { userId, title: notice.title, body: notice.body, href: notice.href, topic: notice.topic });
      }
    },
  });
  return {
    ...base,
    async preferences(conn, userId, opts) {
      const [wire, nouns] = await Promise.all([base.preferences(conn, userId, opts), getSettings(dbx)]);
      const topics = wire.topics.filter((t) => hasTopic(t.id)).map((t) => ({ ...t, label: renameRecords(t.label, nouns), hint: t.hint ? renameRecords(t.hint, nouns) : t.hint }));
      return { ...wire, topics };
    },
  };
}

export const connOf = (dbx: DbOrTx) => drizzleRunner(dbx as never);

interface PushNotice {
  title: string;
  body?: string | null;
  url?: string | null;
  tag?: string | null;
  kind?: NoticeKind;
}

/** A notice with a tag folds into the person's unread notice with the same tag; read ones stay as read. */
export async function writeNotice(dbx: DbOrTx, userIds: readonly string[], notice: PushNotice): Promise<void> {
  // A path inside Fennec only: the bell routes it with the app's router.
  const href = notice.url && /^\/(?!\/)/.test(notice.url) ? notice.url : null;
  const { tone, topic } = KINDS[notice.kind ?? kindOf(href)];
  await inboxOf(dbx).notify(connOf(dbx), {
    to: userIds,
    topic: topic.id,
    title: notice.title.slice(0, 300),
    body: notice.body ? notice.body.slice(0, 1_000) : null,
    href,
    tone,
    groupKey: notice.tag,
  });
}

const NOTICE_RETENTION_DAYS = 90;
export const sweepNotices = (dbx: DbOrTx, now = new Date()) =>
  inboxOf(dbx).sweep(connOf(dbx), new Date(now.getTime() - NOTICE_RETENTION_DAYS * 86_400_000));

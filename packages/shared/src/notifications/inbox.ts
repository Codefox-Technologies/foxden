/**
 * The suite's one notification inbox, over one table shape (`inbox@1`, `../db/chassis.mjs`).
 * - A notice is written as it reads (`title`, `body`, `href`), so Admin can merge every product's without knowing
 * any of them.
 * - Write it in the same transaction as the event it reports.
 * - Who a notice goes to stays in the product: a recipient rule is an authorization rule.
 */

import type { EmailPreferences, EmailWhen, NoticeExtra, PreferencesChange } from "./email.ts";
import { toRunner, type InboxConn } from "./inbox-sql.ts";

/** One topic as the product defines it: its words, what it offers, and its default. */
export interface TopicSpec {
  id: string;
  label: string;
  hint?: string;
  /** The email choices it offers. A product with no digest offers `["now", "off"]`. */
  offers: readonly EmailWhen[];
  /** Until the person chooses. */
  defaults: { inbox: boolean; email: EmailWhen };
  /** False where the feed row cannot be turned off (a product's own safety notice). Defaults to true. */
  inboxChoice?: boolean;
}
export type { InboxConn } from "./inbox-sql.ts";

export const NOTICE_TONES = ["neutral", "accent", "success", "warning", "danger"] as const;
export type NoticeTone = (typeof NOTICE_TONES)[number];

/** One notice as every reader receives it: the product's own feed, Admin's merged one, an MCP tool. */
export interface Notice {
  id: string;
  /** The product that wrote it; set by Admin on the merged feed, null on a product's own. */
  app: string | null;
  topic: string;
  title: string;
  body: string | null;
  /** A path in the product that wrote it (Admin makes it absolute on the merged feed). */
  href: string | null;
  actorName: string | null;
  tone: NoticeTone | null;
  /** How many events this unread notice stands for (coalesced on `groupKey`). */
  count: number;
  readAt: string | null;
  createdAt: string;
}

/** What a product says when something happens. */
export interface NoticeDraft {
  /** The product's user ids. A product resolves its recipients; the inbox never decides who may know. */
  to: readonly string[];
  topic: string;
  title: string;
  body?: string | null;
  /** A path in this product, starting with `/`. */
  href?: string | null;
  actorName?: string | null;
  tone?: NoticeTone | null;
  /** Unread notices with the same key fold into one, counted, carrying the newest words. */
  groupKey?: string | null;
}

/** One person who asked for this notice by email at once: the product mails it its own way. */
export interface NoticeMail {
  userId: string;
  notice: Notice;
}

/** One person's digest: their unmailed notices on digest topics, oldest first. */
export interface NoticeDigest {
  userId: string;
  notices: Notice[];
}

export interface InboxOptions {
  /** The product's topics. A notice on a topic not listed here is refused: a typo is a bug, not a silent drop. */
  topics: readonly TopicSpec[];
  /** Mails the people who want a notice at once. Left out, the product sends no notice email. */
  deliver?: (conn: InboxConn, mails: NoticeMail[]) => Promise<void>;
  /** Whether this install can send mail at all: the settings modal's email column. */
  mail?: boolean;
  /** The product's other choices about being told (`NoticeExtra`), kept in its own tables. */
  extras?: {
    read: (userId: string) => Promise<NoticeExtra[]>;
    write: (userId: string, change: Record<string, string>) => Promise<void>;
  };
  newId?: () => string;
}

export interface ListOptions {
  limit?: number;
  unreadOnly?: boolean;
  /** Keyset: the last notice of the previous page. */
  before?: { createdAt: string; id: string } | null;
}

export const LIST_MAX = 100;

const COLUMNS = `id, topic, title, body, href, actor_name AS "actorName", tone, count,
  to_char(read_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "readAt",
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
  user_id AS "userId"`;

type Row = Omit<Notice, "app"> & { userId: string };
const asNotice = ({ userId: _userId, ...row }: Row): Notice => ({ ...row, app: null, count: Number(row.count) });

function randomId(): string {
  return `ntc_${crypto.randomUUID().replace(/-/g, "")}`;
}

export type Inbox = ReturnType<typeof createInbox>;

export function createInbox(options: InboxOptions) {
  const topics = new Map(options.topics.map((t) => [t.id, t]));
  const newId = options.newId ?? randomId;
  const topicOf = (id: string): TopicSpec => {
    const spec = topics.get(id);
    if (!spec) throw new Error(`inbox: unknown topic "${id}"`);
    return spec;
  };

  /** Each person's choice for one topic, the default where they never chose. */
  async function wants(conn: InboxConn, userIds: readonly string[], spec: TopicSpec) {
    const run = toRunner(conn);
    const rows = userIds.length
      ? ((await run(`SELECT user_id AS "userId", inbox, email_when AS "email" FROM inbox_choices WHERE topic = ? AND user_id IN (SELECT jsonb_array_elements_text(?::text::jsonb))`, [spec.id, JSON.stringify(userIds)])) as Array<{ userId: string; inbox: boolean; email: EmailWhen }>)
      : [];
    const own = new Map(rows.map((r) => [r.userId, r]));
    return new Map(
      userIds.map((id) => {
        const row = own.get(id);
        const inbox = spec.inboxChoice === false ? true : (row?.inbox ?? spec.defaults.inbox);
        const email = row && spec.offers.includes(row.email) ? row.email : spec.defaults.email;
        return [id, { inbox, email, own: Boolean(row) }];
      }),
    );
  }

  const inbox = {
    topics: options.topics,

    /** Writes the notice for everyone who keeps this topic in their inbox, and mails those who asked at once. */
    async notify(conn: InboxConn, draft: NoticeDraft): Promise<Notice[]> {
      const spec = topicOf(draft.topic);
      const to = [...new Set(draft.to.filter(Boolean))];
      if (to.length === 0) return [];
      if (draft.href && !draft.href.startsWith("/")) throw new Error("inbox: href must be a path in this product");
      const choices = await wants(conn, to, spec);
      const run = toRunner(conn);
      const written: Notice[] = [];
      const mails: NoticeMail[] = [];
      for (const userId of to) {
        const choice = choices.get(userId)!;
        // Off in the inbox and off by mail: nothing to keep. Off in the inbox but on a digest: kept out of sight until it is mailed.
        if (!choice.inbox && choice.email === "off") continue;
        const [row] = (await run(
          `INSERT INTO inbox_notices (id, user_id, topic, title, body, href, actor_name, tone, group_key, in_inbox, emailed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? THEN NULL ELSE now() END)
           ON CONFLICT (user_id, group_key) WHERE read_at IS NULL AND group_key IS NOT NULL
           DO UPDATE SET count = inbox_notices.count + 1, title = excluded.title, body = excluded.body, href = excluded.href,
             actor_name = excluded.actor_name, tone = excluded.tone, created_at = now(), emailed_at = excluded.emailed_at
           RETURNING ${COLUMNS}`,
          [
            newId(),
            userId,
            spec.id,
            draft.title,
            draft.body ?? null,
            draft.href ?? null,
            draft.actorName ?? null,
            draft.tone ?? null,
            draft.groupKey ?? null,
            choice.inbox,
            choice.email === "digest",
          ],
        )) as Row[];
        const notice = asNotice(row!);
        written.push(notice);
        if (choice.email === "now") mails.push({ userId, notice });
      }
      if (mails.length && options.deliver) await options.deliver(conn, mails);
      return written;
    },

    async list(conn: InboxConn, userId: string, opts: ListOptions = {}): Promise<Notice[]> {
      const limit = Math.min(Math.max(1, opts.limit ?? 50), LIST_MAX);
      const params: unknown[] = [userId];
      let where = "user_id = ? AND in_inbox";
      if (opts.unreadOnly) where += " AND read_at IS NULL";
      if (opts.before) {
        where += ` AND (date_trunc('milliseconds', created_at), id) < (?::timestamptz, ?)`;
        params.push(opts.before.createdAt, opts.before.id);
      }
      params.push(limit);
      const rows = (await toRunner(conn)(
        `SELECT ${COLUMNS} FROM inbox_notices WHERE ${where} ORDER BY date_trunc('milliseconds', created_at) DESC, id DESC LIMIT ?`,
        params,
      )) as Row[];
      return rows.map(asNotice);
    },

    async unread(conn: InboxConn, userId: string): Promise<number> {
      const [row] = (await toRunner(conn)(`SELECT count(*)::int AS n FROM inbox_notices WHERE user_id = ? AND in_inbox AND read_at IS NULL`, [userId])) as Array<{ n: number }>;
      return Number(row?.n ?? 0);
    },

    /** Marks these (or every) unread notice of this person read. Never someone else's. */
    async markRead(conn: InboxConn, userId: string, ids?: readonly string[]): Promise<number> {
      if (ids && ids.length === 0) return 0;
      const rows = await toRunner(conn)(
        `UPDATE inbox_notices SET read_at = now() WHERE user_id = ? AND read_at IS NULL${ids ? " AND id IN (SELECT jsonb_array_elements_text(?::text::jsonb))" : ""} RETURNING id`,
        ids ? [userId, JSON.stringify(ids)] : [userId],
      );
      return rows.length;
    },

    /** Deletes these (or every) notice of this person. */
    async clear(conn: InboxConn, userId: string, ids?: readonly string[]): Promise<number> {
      if (ids && ids.length === 0) return 0;
      const rows = await toRunner(conn)(`DELETE FROM inbox_notices WHERE user_id = ?${ids ? " AND id IN (SELECT jsonb_array_elements_text(?::text::jsonb))" : ""} RETURNING id`, ids ? [userId, JSON.stringify(ids)] : [userId]);
      return rows.length;
    },

    /** Deletes every notice older than this, for everyone: the product's retention. */
    async sweep(conn: InboxConn, olderThan: Date): Promise<number> {
      return (await toRunner(conn)(`DELETE FROM inbox_notices WHERE created_at < ?::timestamptz RETURNING id`, [olderThan.toISOString()])).length;
    },

    /** The settings modal's wire: every topic with this person's choice. */
    async preferences(conn: InboxConn, userId: string, opts: { settingsHref?: string | null } = {}): Promise<EmailPreferences> {
      const list = await Promise.all(options.topics.map(async (t) => [t, (await wants(conn, [userId], t)).get(userId)!] as const));
      const extras = await options.extras?.read(userId);
      return {
        mail: options.mail ?? Boolean(options.deliver),
        settingsHref: opts.settingsHref ?? null,
        topics: list.map(([t, c]) => ({
          id: t.id,
          label: t.label,
          hint: t.hint,
          offers: t.offers,
          email: c.email,
          standard: t.defaults.email,
          own: c.own,
          ...(t.inboxChoice === false ? {} : { inbox: c.inbox }),
        })),
        ...(extras?.length ? { extras } : {}),
      };
    },

    /** Stores a change read by `readPreferencesChange`, keeping each topic's other half as it was. */
    async applyPreferences(conn: InboxConn, userId: string, change: PreferencesChange): Promise<void> {
      const ids = [...new Set([...Object.keys(change.email), ...Object.keys(change.inbox)])];
      const run = toRunner(conn);
      for (const id of ids) {
        const spec = topicOf(id);
        const now = (await wants(conn, [userId], spec)).get(userId)!;
        await run(
          `INSERT INTO inbox_choices (user_id, topic, inbox, email_when) VALUES (?, ?, ?, ?)
           ON CONFLICT (user_id, topic) DO UPDATE SET inbox = excluded.inbox, email_when = excluded.email_when, updated_at = now()`,
          [userId, id, change.inbox[id] ?? now.inbox, change.email[id] ?? now.email],
        );
      }
      if (change.extras) await options.extras?.write(userId, change.extras);
    },

    /**
     * Collects unmailed notices on digest topics and marks them mailed. The product runs it on its own schedule; a
     * digest it fails to send is lost, not resent.
     */
    async takeDigests(conn: InboxConn): Promise<NoticeDigest[]> {
      const rows = (await toRunner(conn)(
        `UPDATE inbox_notices SET emailed_at = now() WHERE emailed_at IS NULL RETURNING ${COLUMNS}`,
        [],
      )) as Row[];
      const by = new Map<string, Notice[]>();
      for (const row of rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
        by.set(row.userId, [...(by.get(row.userId) ?? []), asNotice(row)]);
      }
      return [...by].map(([userId, notices]) => ({ userId, notices }));
    },
  };
  return inbox;
}

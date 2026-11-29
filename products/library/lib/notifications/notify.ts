/**
 * Where Library tells a person something (design §9): room activity on a room they own (a first open,
 * someone reading now, a question) and a room's gate asking them to let a visitor in (WS9's owner
 * approval, `gate.approval`); phase 3's kinds (./topics.ts: mentions, replies, suggestions, watching,
 * clashes, shares, credentials) arrive through the same call. A feature calls it where the design puts
 * it, in the transaction of the write that causes it (or in the delivery lane's fan-out, ./fanout/).
 *
 * - **§9's rule binds it:** nobody is told about a page they cannot read (§7.5), nor about a room they can
 *   no longer see, and nobody switched off (or an agent, which has no inbox) is told anything. Each is
 *   checked here, at the moment of telling, never trusted from the caller.
 * - **A share instead of a space** (§8.4): a colleague a page was shared with reaches it through the share,
 *   not the page's space, so a notice about it names the share (`shareId`), and the share must still be
 *   live, to them, on a page not in the trash (`shareReaches`). Otherwise a notice naming a page needs the
 *   person to read the page (`getPage`).
 * - **Never the actor, never an agent.** Nobody is told about their own act (`actorId`), and an agent has
 *   no inbox.
 * - **Each person's choices** by topic (./choices.ts: their own, else their organisation's, else §9's): the
 *   inbox on or off, and email at once, in the digest, or off. Mail "now" goes through the delivery lane
 *   while mail is set up: room activity as `library.deliver.email.room-alert` (lib/outbox/handlers/rooms.ts),
 *   every other notice as `library.deliver.email.notice` (lib/outbox/handlers/email.ts), which checks the
 *   person, their choice, the page and the share again at sending. Mail in the digest is the entry itself,
 *   marked `email_state = 'digest'` (kept out of the inbox when its person wants the topic by digest only),
 *   which their next digest gathers (./digest.ts). A mention an AI made follows the person's "mentions made
 *   by an AI" choice (`byAi`).
 * - **Told once:** a notice carries a `dedupeKey`, and a person is told about one key once, however many
 *   times the cause is written (a retried beat, a racing tab): the inbox row is unique on it, and the mail's
 *   job key is made from it. A `rewrite` notice is the exception, on purpose: its entry is rewritten in
 *   place (who, how many), unread again and owed to the digest again, as one entry per watched page per
 *   digest period is (./fanout/watch.ts); its mail at once still goes once per key.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { email as mailConfig } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { notifications, pages, shares, users, type NotificationTopic } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { getPage } from "@/lib/pages/queries";
import { roomFor } from "@/lib/rooms/rooms";
import { liveShare } from "@/lib/shares/share";
import { choicesFor, noticeSettingsOf, setTopicChoices } from "./choices";
import { topicOf, type EmailWhen, type TopicChoices } from "./topics";

export interface Notice {
  organisationId: string;
  /** Who is told. */
  userId: string;
  /** What happened, as the inbox and each person's choices group it (`room.opened`, `room.question`...). */
  kind: string;
  /** The one line a person reads. */
  title: string;
  /** More, under it (the panel shows two lines; the mail all of it). */
  body?: string | null;
  /** Where it opens, in Library. */
  href: string;
  /** Who did it, drawn as their face. */
  actorName?: string | null;
  /** What it is about, beside its time. */
  context?: string | null;
  /** The page it is about, if any: the person must still be able to read it (or, with `shareId`, the share's page). */
  pageId?: string;
  /**
   * The share a colleague reaches the page through (§8.4), in place of the page's space: it must still be
   * live, made to them, and on `pageId` when that is given.
   */
  shareId?: string;
  /** The thread, comment or proposal it is about, for its links and to tell one apart. */
  subject?: string;
  /** The room it is about, if any: the person must still be able to see it. */
  roomId?: string;
  visitId?: string;
  questionId?: string;
  /** One notification per person and key: told twice is told once. Without one, each call tells anew. */
  dedupeKey?: string;
  /** When it happened (the mail says it, and a mail first tried long after it is not sent); now by default. */
  at?: Date;
  /** Who did it: they are never told about their own act. */
  actorId?: string;
  /** A mention made by an AI (an MCP write, or an agent): it follows the person's "mentions made by an AI" choice. */
  byAi?: boolean;
  /**
   * Rewrite the entry with this `dedupeKey` in place when there is one (its title, body, face, context and
   * `detail`), unread again and owed to the digest again, rather than leaving it: one entry per watched page
   * per digest period. Its mail at once still goes once per key.
   */
  rewrite?: boolean;
  /** What a rewritten entry tallies, kept with it for the next rewrite (who, how many). */
  detail?: Record<string, unknown>;
}

/** Phase 2's shape of a choice: the inbox, and email at once or not. ./choices.ts holds every topic's whole choice. */
export interface Choices {
  inbox: boolean;
  email: boolean;
}

/** Sets a topic's choice from phase 2's shape (email on is at once), or its whole choice. */
export async function setChoices(db: DbOrTx, user: { id: string; organisationId: string }, topic: NotificationTopic, choices: Choices | TopicChoices): Promise<void> {
  const email: EmailWhen = typeof choices.email === "boolean" ? (choices.email ? "now" : "off") : choices.email;
  await setTopicChoices(db, user, topic, { inbox: choices.inbox, email });
}

/**
 * Whether a colleague still reaches a page through this share (§8.4): live, made to them, its page not in
 * the trash, and on `pageId` when given. A share to someone else, or to an address, is never theirs.
 */
export async function shareReaches(db: DbOrTx, viewer: { id: string; organisationId: string }, shareId: string, pageId?: string): Promise<boolean> {
  const [row] = await db
    .select({ id: shares.id })
    .from(shares)
    .innerJoin(pages, and(eq(pages.organisationId, shares.organisationId), eq(pages.id, shares.pageId)))
    .where(
      and(
        eq(shares.id, shareId),
        eq(shares.organisationId, viewer.organisationId),
        eq(shares.kind, "member"),
        eq(shares.userId, viewer.id),
        liveShare(),
        isNull(pages.trashedAt),
        ...(pageId ? [eq(shares.pageId, pageId)] : []),
      ),
    );
  return !!row;
}

/** Tells each person what the notice says, where the rules let it; answers the inbox rows written. */
export async function notify(tx: DbOrTx, notices: Notice[]): Promise<string[]> {
  const written: string[] = [];
  for (const given of notices) {
    const n = { ...given, at: given.at ?? new Date(), dedupeKey: given.dedupeKey ?? `${given.kind}:${newId("ntf")}` };
    if (n.actorId === n.userId) continue;
    const [user] = await tx.select().from(users).where(and(eq(users.organisationId, n.organisationId), eq(users.id, n.userId)));
    if (!user || user.deactivatedAt || user.kind !== "person") continue;
    const viewer = { id: user.id, organisationId: user.organisationId, role: user.role };
    if (n.shareId ? !(await shareReaches(tx, viewer, n.shareId, n.pageId)) : n.pageId && !(await getPage(tx, viewer, n.pageId))) continue;
    if (n.roomId && !(await roomFor(tx, viewer, n.roomId))) continue;
    const topic = topicOf(n.kind);
    const choices: TopicChoices = topic ? await choicesFor(tx, user, topic) : { inbox: true, email: "off" };
    let email: EmailWhen = mailConfig() ? choices.email : "off";
    if (email !== "off" && (email === "digest" || (topic === "mention" && n.byAi))) {
      const settings = await noticeSettingsOf(tx, user);
      if (topic === "mention" && n.byAi && settings.aiMentions === "digest") email = "digest";
      // A person whose digest is off gets nothing by digest: it stays in their inbox, if that is on.
      if (email === "digest" && settings.digest === "off") email = "off";
    }
    if (choices.inbox || email === "digest") {
      const values = {
        id: newId("ntf"),
        organisationId: n.organisationId,
        userId: user.id,
        kind: n.kind,
        title: n.title.slice(0, 300),
        body: n.body ? n.body.slice(0, 2000) : null,
        href: n.href,
        actorName: n.actorName?.slice(0, 120) || null,
        context: n.context?.slice(0, 200) || null,
        roomId: n.roomId ?? null,
        visitId: n.visitId ?? null,
        questionId: n.questionId ?? null,
        pageId: n.pageId ?? null,
        shareId: n.shareId ?? null,
        subject: n.subject?.slice(0, 80) || null,
        dedupeKey: n.dedupeKey,
        inInbox: choices.inbox,
        emailState: email === "digest" ? ("digest" as const) : null,
        detail: n.detail ?? null,
        createdAt: n.at,
        updatedAt: n.at,
      };
      const insert = tx.insert(notifications).values(values);
      const [row] = n.rewrite
        ? await insert
            .onConflictDoUpdate({
              target: [notifications.organisationId, notifications.userId, notifications.dedupeKey],
              set: {
                title: values.title,
                body: values.body,
                actorName: values.actorName,
                context: values.context,
                detail: values.detail,
                inInbox: values.inInbox,
                emailState: values.emailState,
                digestOn: null,
                readAt: null,
                createdAt: values.createdAt,
                updatedAt: values.updatedAt,
              },
            })
            .returning({ id: notifications.id, inserted: sql<boolean>`xmax = 0` })
        : await insert.onConflictDoNothing().returning({ id: notifications.id, inserted: sql<boolean>`true` });
      // Already told about this (a retried write): nothing more, not even the mail.
      if (!row) continue;
      if (choices.inbox) written.push(row.id);
      if (!row.inserted) continue;
    }
    if (email === "now") {
      const mail = { organisationId: n.organisationId, userId: user.id, title: n.title, body: n.body ?? null, href: n.href, at: n.at.toISOString() };
      await enqueueDelivery(
        tx,
        topic === "room" ? "library.deliver.email.room-alert" : "library.deliver.email.notice",
        // A room's alert names its room, so the lane sends nothing once the room is deleted (0044).
        topic === "room" ? { ...mail, roomId: n.roomId ?? null } : { ...mail, kind: n.kind, pageId: n.pageId ?? null, shareId: n.shareId ?? null },
        { idempotencyKey: `notice:${user.id}:${n.dedupeKey}` },
      );
    }
  }
  return written;
}

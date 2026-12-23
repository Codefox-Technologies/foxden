import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { unsubscribeHeaders } from "@codefox/shared/email/envelope";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { visitorAuthorName } from "@/lib/domain/projection";
import { noteUndelivered } from "@/lib/domain/undelivered";
import { embedForSlug } from "@/lib/embed/settings";
import { RESUME_LINK_MS, signLink, UNSUBSCRIBE_LINK_MS } from "./links";
import { renderReplyEmail, REPLIES_SHOWN } from "./reply-template";
import { type EmailMessage, mailRefused } from "./transport";
import { organisationName } from "@/lib/org";

// A reply is emailed once it has gone unseen for a minute: long enough that a visitor still in the chat reads it
// there instead, short enough that one who left hears promptly. Emails to one conversation are at least five minutes
// apart, so a person typing three quick replies sends one email that quotes all three.
const UNSEEN_DELAY_SECONDS = 60;
const COOLDOWN_SECONDS = 5 * 60;
const GIVE_UP_MS = 24 * 60 * 60_000;

type Due = { id: string; slug: string; subject: string; contact_id: string; contact_name: string; email: string; previous: string | null; floor: string; newest: string | null; age_ms: number };
type Reply = { author_name: string; body: string; attachments: number; agent_authored: boolean };
export type Sender = (message: EmailMessage, displayName: string) => Promise<unknown>;

function resumeUrl(baseUrl: string, slug: string, token: string): string {
  return `${baseUrl.replace(/\/$/, "")}/chat/${encodeURIComponent(slug)}/resume?t=${encodeURIComponent(token)}`;
}

function markUrl(baseUrl: string, slug: string, revision: number): string {
  return `${baseUrl.replace(/\/$/, "")}/chat/${encodeURIComponent(slug)}/mark?v=${revision}`;
}

// The footer link opens a page with a button; the List-Unsubscribe header names the endpoint that button posts to.
function unsubscribeUrl(baseUrl: string, slug: string, token: string, oneClick = false): string {
  return `${baseUrl.replace(/\/$/, "")}/chat/${encodeURIComponent(slug)}/email-updates${oneClick ? "/stop" : ""}?t=${encodeURIComponent(token)}`;
}

// Each conversation is claimed (its watermark moved) inside a row lock before its email goes out, so two workers
// never mail the same replies. A send that failed for now puts the watermark back, so the cooldown paces the next
// try; one that is refused, or still failing a day after the reply, is said in the conversation.
export async function processReplyEmails(db: Database, send: Sender, limit = 10): Promise<number> {
  const candidates = await db.execute(sql`
    select c.id from conversations c
    join contacts ct on ct.id = c.contact_id
    where ct.email is not null and ct.email_notifications
      and (c.email_notified_at is null or c.email_notified_at < clock_timestamp() - make_interval(secs => ${COOLDOWN_SECONDS}))
      and exists (
        select 1 from messages m
        where m.conversation_id = c.id and m.kind = 'outgoing'
          and m.created_at > coalesce(c.email_notified_through, '-infinity'::timestamptz)
          and m.created_at < clock_timestamp() - make_interval(secs => ${UNSEEN_DELAY_SECONDS})
      )
    order by c.updated_at
    limit ${limit}
  `);
  let sent = 0;
  for (const candidate of candidates) {
    if (await notifyConversation(db, String(candidate.id), send)) sent++;
  }
  return sent;
}

async function notifyConversation(db: Database, conversationId: string, send: Sender): Promise<boolean> {
  const claimed = await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    // Re-read under the lock: the visitor may have opened the chat, or another worker sent this, since the scan.
    const rows = await tx.execute(sql`
      select c.id, i.slug, c.subject, ct.id as contact_id, ct.name as contact_name, ct.email,
        c.email_notified_through::text as previous, floor.at::text as floor,
        (
          select max(m.created_at)::text from messages m
          where m.conversation_id = c.id and m.kind = 'outgoing' and m.created_at > floor.at
            and m.created_at < clock_timestamp() - make_interval(secs => ${UNSEEN_DELAY_SECONDS})
        ) as newest,
        -- How long the oldest of them has gone without its email.
        (
          select extract(epoch from (clock_timestamp() - min(m.created_at))) * 1000 from messages m
          where m.conversation_id = c.id and m.kind = 'outgoing' and m.created_at > floor.at
        ) as age_ms
      from conversations c
      -- Replies at or before this were emailed already or read in the chat.
      cross join lateral (
        select greatest(
          coalesce(c.email_notified_through, '-infinity'::timestamptz),
          coalesce((select max(vs.last_seen_at) from visitor_sessions vs where vs.conversation_id = c.id), '-infinity'::timestamptz)
        ) as at
      ) floor
      join contacts ct on ct.id = c.contact_id
      join inboxes i on i.id = c.inbox_id
      where c.id = ${conversationId} and ct.email is not null and ct.email_notifications
        and (c.email_notified_at is null or c.email_notified_at < clock_timestamp() - make_interval(secs => ${COOLDOWN_SECONDS}))
      for update of c skip locked
    `);
    const due = rows[0] as Due | undefined;
    if (!due) return null;
    // Nothing to email: every unemailed reply was read in the chat, or is still inside the delay. A reply inside the
    // delay holds the watermark where it is, so it is considered again on the next pass.
    if (!due.newest) {
      const pending = await tx.execute(sql`
        select 1 from messages m
        where m.conversation_id = ${conversationId} and m.kind = 'outgoing'
          and m.created_at > coalesce(${due.previous}::timestamptz, '-infinity'::timestamptz)
          and m.created_at >= clock_timestamp() - make_interval(secs => ${UNSEEN_DELAY_SECONDS})
        limit 1`);
      if (!pending.length) {
        await tx.execute(sql`
          update conversations set email_notified_through = (
            select max(created_at) from messages where conversation_id = ${conversationId} and kind = 'outgoing'
          ) where id = ${conversationId}`);
      }
      return null;
    }
    const replies = await tx.execute(sql`
      select m.author_name, m.body, m.agent_authored, (select count(*)::int from message_attachments a where a.message_id = m.id) as attachments
      from messages m
      where m.conversation_id = ${conversationId} and m.kind = 'outgoing'
        and m.created_at > ${due.floor}::timestamptz and m.created_at <= ${due.newest}::timestamptz
      order by m.created_at, m.id`);
    // The message these replies answer: the visitor's latest before the newest reply, quoted as "You wrote".
    const asked = await tx.execute(sql`
      select body from messages
      where conversation_id = ${conversationId} and kind = 'incoming' and created_at <= ${due.newest}::timestamptz
      order by created_at desc, id desc limit 1`);
    await tx.execute(sql`
      update conversations set email_notified_through = ${due.newest}::timestamptz, email_notified_at = clock_timestamp()
      where id = ${conversationId}`);
    return { due, replies: replies as unknown as Reply[], visitorMessage: String(asked[0]?.body ?? due.subject) };
  });
  if (!claimed) return false;

  const { due, replies, visitorMessage } = claimed;
  const embed = await embedForSlug(db, due.slug);
  const title = embed?.appearance.title ?? organisationName();
  const secret = config().APP_SECRET;
  const now = Date.now();
  const resume = signLink(secret, { purpose: "resume", conversationId, contactId: due.contact_id, expiresAt: now + RESUME_LINK_MS });
  const unsubscribe = signLink(secret, { purpose: "unsubscribe", conversationId, contactId: due.contact_id, expiresAt: now + UNSUBSCRIBE_LINK_MS });
  const shown = replies.slice(-REPLIES_SHOWN);
  const unsubscribeLink = unsubscribeUrl(config().BASE_URL, due.slug, unsubscribe);
  const rendered = renderReplyEmail({
    title,
    tagline: embed?.appearance.greeting ?? "",
    // The inbox's own mark is a `data:` URL, served to mail clients by this instance's mark route. The company's
    // (an inbox with none of its own, under Codefox Admin) is already an address a mail client can fetch.
    logoUrl: embed?.settings.markImage ? markUrl(config().BASE_URL, due.slug, embed.settings.revision) : embed?.appearance.markImage ?? null,
    accent: embed?.appearance.accent ?? "#8F6295",
    ink: embed?.appearance.ink ?? "#FFFFFF",
    contactName: due.contact_name,
    visitorMessage,
    replies: shown.map((reply) => ({ authorName: reply.agent_authored ? `${visitorAuthorName(reply.author_name)} (AI)` : visitorAuthorName(reply.author_name), body: reply.body, attachments: Number(reply.attachments), agentAuthored: reply.agent_authored })),
    moreCount: replies.length - shown.length,
    resumeUrl: resumeUrl(config().BASE_URL, due.slug, resume),
    unsubscribeUrl: unsubscribeLink,
  });
  try {
    await send({
      to: due.email,
      ...rendered,
      headers: unsubscribeHeaders(unsubscribeUrl(config().BASE_URL, due.slug, unsubscribe, true), { oneClick: true }),
    }, title);
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 120) : "unknown";
    if (!mailRefused(reason) && Number(due.age_ms) < GIVE_UP_MS) {
      await db.execute(sql`
        update conversations set email_notified_through = ${due.previous}::timestamptz
        where id = ${conversationId} and email_notified_through = ${due.newest}::timestamptz`);
      console.error(`reply_email_retry: ${conversationId} ${reason}`);
      return false;
    }
    await db.transaction(async (tx) => noteUndelivered(tx as unknown as Database, {
      conversationId, messageId: null, action: "reply_email_failed", reason, waits: false,
      note: "The email telling them about the last reply was not delivered. The reply is in their chat, if they come back to it.",
    }));
    return false;
  }
  // The address is not written into the audit trail; the contact row already holds it.
  await db.execute(sql`
    insert into audit_events (id, conversation_id, action, details)
    values (${randomUUID()}, ${conversationId}, 'reply_email_sent', ${JSON.stringify({ replies: replies.length })}::jsonb)`);
  return true;
}

import { randomBytes, randomUUID } from "node:crypto";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { sql } from "drizzle-orm";
import { autoActive } from "@/lib/ai/policy";
import type { Database } from "@/lib/db/client";
import { emailAvailable } from "@/lib/email/transport";
import { AppError } from "@/lib/errors";
import { notFound, validateBody } from "./access";
import { appendIncomingMessage } from "./incoming";
import { noteOwnerLookup } from "./owner-notice";
import { ATTACHMENTS_MAX_PER_MESSAGE, storeAttachment, type AttachmentUpload } from "./attachments";
import { INBOX_RETIRED_MESSAGE } from "./inboxes";
import { decodeCursor, projectMessagePage } from "./projection";
import type { ConversationStatus, MessageProjectionRow, MessageView } from "./types";

const VISITOR_SESSION_MS = 30 * 24 * 60 * 60 * 1000;

type VisitorSessionRow = {
  id: string;
  inbox_id: string;
  inbox_slug: string;
  inbox_retired_at: Date | string | null;
  channel_identity_id: string;
  contact_id: string;
  contact_name: string;
  contact_email: string | null;
  contact_email_notifications: boolean;
  conversation_id: string | null;
  expires_at: Date;
};

async function visitorSession(db: Database, token: string, lock = false): Promise<VisitorSessionRow | null> {
  const rows = await db.execute(sql`
    select vs.id, vs.inbox_id, i.slug as inbox_slug, i.retired_at as inbox_retired_at, vs.channel_identity_id, ci.contact_id, ct.name as contact_name,
      ct.email as contact_email, ct.email_notifications as contact_email_notifications, vs.conversation_id, vs.expires_at
    from visitor_sessions vs
    join inboxes i on i.id = vs.inbox_id
    join channel_identities ci on ci.id = vs.channel_identity_id
    join contacts ct on ct.id = ci.contact_id
    where vs.token_digest = ${sha256Hex(token)} and vs.expires_at > now()
    limit 1
    ${lock ? sql`for update of vs` : sql.empty()}
  `);
  return (rows[0] as VisitorSessionRow | undefined) ?? null;
}

// Where reply emails go for this visitor, and whether they still want them.
// available is false when this instance cannot send email, and the chat then never asks for an address for updates.
type VisitorEmail = { address: string | null; updates: boolean; available: boolean };

export async function startVisitorSession(
  db: Database,
  input: { inboxSlug: string; name: string; email?: string },
): Promise<{ token: string; sessionId: string; expiresAt: Date }> {
  const name = input.name.trim();
  const email = input.email?.trim().toLowerCase() || null;
  if (!name || name.length > 200 || (email && email.length > 320)) {
    throw new AppError("invalid_visitor", 400, "A valid visitor name and email are required.");
  }
  const inboxRows = await db.execute(sql`select id, retired_at from inboxes where slug = ${input.inboxSlug.trim().toLowerCase()} limit 1`);
  const inbox = inboxRows[0] as { id: string; retired_at: Date | string | null } | undefined;
  if (!inbox) throw notFound();
  // One of the two places a retired channel is refused (`restartVisitorSession` is the other). 410 rather than 404:
  // the copy after a 404 ("check the address") would send a person looking for a typo. What a retired channel already
  // holds keeps working.
  if (inbox.retired_at) throw new AppError("inbox_retired", 410, INBOX_RETIRED_MESSAGE);

  const token = randomBytes(32).toString("base64url");
  const sessionId = randomUUID();
  const expiresAt = new Date(Date.now() + VISITOR_SESSION_MS);
  await db.transaction(async (transaction) => {
    const contactId = randomUUID();
    const identityId = randomUUID();
    await transaction.execute(sql`
      insert into contacts (id, name, email, email_verified) values (${contactId}, ${name}, ${email}, false)
    `);
    await transaction.execute(sql`
      insert into channel_identities (id, inbox_id, contact_id, channel, external_id)
      values (${identityId}, ${inbox.id}, ${contactId}, 'web', ${randomUUID()})
    `);
    await transaction.execute(sql`
      insert into visitor_sessions (id, inbox_id, channel_identity_id, token_digest, expires_at)
      values (${sessionId}, ${inbox.id}, ${identityId}, ${sha256Hex(token)}, ${expiresAt.toISOString()}::timestamptz)
    `);
  });
  return { token, sessionId, expiresAt };
}

// A fresh session for the same contact, keeping the inbox and channel identity; the conversation is created on the
// next message. The old session is left valid: a stale frame that loses its credential tells the host page to drop
// the stored token, which would erase the replacement this returns.
export async function restartVisitorSession(
  db: Database,
  token: string,
): Promise<{ token: string; sessionId: string; expiresAt: Date }> {
  const session = await visitorSession(db, token);
  if (!session) throw notFound();
  // The other way a conversation begins: a restart carries no conversation, so the next message makes one. A
  // retired channel refuses it for the same reason it refuses a new session — reading and answering the thread
  // this visitor already has is what keeps working, not opening a second one in a channel that is closed.
  if (session.inbox_retired_at) throw new AppError("inbox_retired", 410, INBOX_RETIRED_MESSAGE);
  const nextToken = randomBytes(32).toString("base64url");
  const sessionId = randomUUID();
  const expiresAt = new Date(Date.now() + VISITOR_SESSION_MS);
  await db.execute(sql`
    insert into visitor_sessions (id, inbox_id, channel_identity_id, token_digest, expires_at)
    values (${sessionId}, ${session.inbox_id}, ${session.channel_identity_id}, ${sha256Hex(nextToken)}, ${expiresAt.toISOString()}::timestamptz)
  `);
  return { token: nextToken, sessionId, expiresAt };
}

export async function resolveVisitorSession(db: Database, token: string): Promise<{ sessionId: string; inboxSlug: string; expiresAt: Date } | null> {
  const session = await visitorSession(db, token);
  return session ? { sessionId: session.id, inboxSlug: session.inbox_slug, expiresAt: new Date(session.expires_at) } : null;
}

export async function getVisitorConversation(
  db: Database,
  token: string,
  before?: string,
): Promise<{ sessionId: string; id: string | null; messages: MessageView[]; status: ConversationStatus; olderCursor: string | null; agentWorking: boolean; email: VisitorEmail }> {
  const session = await visitorSession(db, token);
  if (!session) throw notFound();
  const email = { address: session.contact_email, updates: session.contact_email_notifications, available: emailAvailable() };
  if (!session.conversation_id) return { sessionId: session.id, id: null, messages: [], status: "open", olderCursor: null, agentWorking: false, email };
  const cursor = before ? decodeCursor(before) : null;
  const conversationRows = await db.execute(sql`
    select status from conversations where id = ${session.conversation_id} and inbox_id = ${session.inbox_id} limit 1
  `);
  const conversation = conversationRows[0] as { status: ConversationStatus } | undefined;
  if (!conversation) throw notFound();
  const rows = await db.execute(sql`
    select id, kind, body, author_name, agent_authored, created_at, created_at::text as created_at_cursor,
      coalesce((
        select json_agg(json_build_object('id', a.id, 'contentType', a.content_type) order by a.created_at)
        from message_attachments a where a.message_id = messages.id
      ), '[]'::json) as attachments
    from messages
    where conversation_id = ${session.conversation_id} and kind <> 'note'
      ${cursor ? sql`and (created_at, id) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)` : sql.empty()}
    order by created_at desc, id desc
    limit 101
  `);
  const projected = projectMessagePage(rows.map((message) => {
    const value = message as { id: string; kind: MessageProjectionRow["kind"]; body: string; author_name: string; agent_authored: boolean; created_at: Date; created_at_cursor: string; attachments: MessageProjectionRow["attachments"] };
    return { id: value.id, kind: value.kind, body: value.body, authorName: value.author_name, agentAuthored: value.agent_authored, aiRunId: null, createdAt: new Date(value.created_at).toISOString(), cursorCreatedAt: value.created_at_cursor, attachments: value.attachments };
  }), "visitor", 100);
  const working = await db.execute(sql`
    select 1 from ai_runs where conversation_id = ${session.conversation_id} and origin = 'agent' and state in ('queued', 'running') limit 1`);
  return { sessionId: session.id, id: session.conversation_id, status: conversation.status, agentWorking: working.length > 0, email, ...projected };
}

export async function sendVisitorMessage(
  db: Database,
  token: string,
  input: { body: string; requestId: string; attachments?: AttachmentUpload[] },
): Promise<Awaited<ReturnType<typeof getVisitorConversation>>> {
  const body = validateBody(input.body);
  const attachmentUploads = (input.attachments ?? []).slice(0, ATTACHMENTS_MAX_PER_MESSAGE);
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const session = await visitorSession(tx, token, true);
    if (!session) throw notFound();
    // Lock order is inbox, then conversation, matching lockAiConversation, or this deadlocks with a staff request
    // that holds the inbox while waiting on the conversation.
    await tx.execute(sql`select id from inboxes where id = ${session.inbox_id} for update`);

    let conversationId = session.conversation_id;
    // What Slack is told (lib/slack/plan.ts): a new conversation, or a resolved one this message reopens.
    let isNew = false;
    let reopened = false;
    if (!conversationId) {
      isNew = true;
      conversationId = randomUUID();
      const subject = body.slice(0, 120);
      // A new conversation in an active auto inbox starts agent-held.
      const { active } = await autoActive(tx, session.inbox_id);
      await tx.execute(sql`
        insert into conversations (id, inbox_id, contact_id, subject, preview, waiting_since, handled_by)
        values (${conversationId}, ${session.inbox_id}, ${session.contact_id}, ${subject}, ${body}, now(), ${active ? "agent" : "people"})
      `);
      await tx.execute(sql`update visitor_sessions set conversation_id = ${conversationId} where id = ${session.id}`);
    } else {
      const locked = await tx.execute(sql`select status from conversations where id = ${conversationId} for update`);
      reopened = locked[0]?.status === "resolved";
    }

    const existingRows = await tx.execute(sql`
      select body, kind from messages
      where conversation_id = ${conversationId} and visitor_session_id = ${session.id}
        and request_id = ${input.requestId}::uuid
      limit 1
    `);
    const existing = existingRows[0] as { body: string; kind: string } | undefined;
    if (existing) {
      if (existing.body !== body || existing.kind !== "incoming") {
        throw new AppError("idempotency_conflict", 409, "This request ID was already used for a different message.");
      }
      return;
    }

    // The channel-agnostic half (`lib/domain/incoming.ts`), shared with WhatsApp: the message row, the
    // conversation's move, the audit line, Slack, and the agent.
    const { messageId } = await appendIncomingMessage(tx, {
      conversationId, body, authorName: session.contact_name, visitorSessionId: session.id,
      requestId: input.requestId, isNew, reopened,
    });
    // Attachments are the web widget's alone and stay here. Stored only once the message row exists, so the
    // foreign key never sees an attachment pointing at a message that isn't there yet.
    for (const upload of attachmentUploads) {
      const stored = await storeAttachment(upload);
      await tx.execute(sql`
        insert into message_attachments (id, message_id, storage_key, content_type, byte_size)
        values (${stored.id}, ${messageId}, ${stored.storageKey}, ${stored.contentType}, ${stored.byteSize})
      `);
    }
  });
  return getVisitorConversation(db, token);
}

// Scoped to this visitor's own conversation: any other attachment id is a 404. So is an image on a staff note, which
// never reaches the visitor.
export async function getVisitorAttachment(db: Database, token: string, attachmentId: string): Promise<{ storageKey: string; contentType: string }> {
  const session = await visitorSession(db, token);
  if (!session || !session.conversation_id) throw notFound();
  const rows = await db.execute(sql`
    select a.storage_key, a.content_type from message_attachments a
    join messages m on m.id = a.message_id
    where a.id = ${attachmentId} and m.conversation_id = ${session.conversation_id} and m.kind <> 'note'
    limit 1
  `);
  const row = rows[0] as { storage_key: string; content_type: string } | undefined;
  if (!row) throw notFound();
  return { storageKey: row.storage_key, contentType: row.content_type };
}

// Public replies the visitor has not seen: everything outgoing after last_seen_at (or ever, before the first seen).
export async function unreadCount(db: Database, token: string): Promise<{ count: number; status: ConversationStatus | null }> {
  const session = await visitorSession(db, token);
  if (!session) throw notFound();
  if (!session.conversation_id) return { count: 0, status: null };
  const rows = await db.execute(sql`
    select c.status, (
      select count(*) from messages m
      where m.conversation_id = c.id and m.kind = 'outgoing' and m.created_at > coalesce(vs.last_seen_at, 'epoch'::timestamptz)
    ) as unread
    from visitor_sessions vs join conversations c on c.id = vs.conversation_id
    where vs.id = ${session.id} limit 1`);
  const row = rows[0] as { status: ConversationStatus; unread: string | number } | undefined;
  return row ? { count: Number(row.unread), status: row.status } : { count: 0, status: null };
}

// The watermark is the newest reply the visitor was shown, never the clock: a reply committed between the page
// they fetched and this acknowledgement stays unread, and the watermark never moves backwards.
export async function markSeen(db: Database, token: string, upTo: string): Promise<{ seenAt: string }> {
  const session = await visitorSession(db, token);
  if (!session) throw notFound();
  const rows = await db.execute(sql`
    update visitor_sessions vs
    set last_seen_at = greatest(coalesce(vs.last_seen_at, 'epoch'::timestamptz), m.created_at)
    from messages m
    where vs.id = ${session.id} and m.id = ${upTo}::uuid and m.conversation_id = vs.conversation_id and m.kind = 'outgoing'
    returning vs.last_seen_at`);
  if (!rows[0]) throw notFound();
  return { seenAt: new Date(rows[0].last_seen_at as string).toISOString() };
}

// The visitor gives (or corrects) the address reply emails go to. Giving one is asking for them, so it turns updates
// back on after an earlier unsubscribe; an empty address stops them without forgetting the contact.
export async function setVisitorEmail(db: Database, token: string, input: { email: string | null }): Promise<VisitorEmail> {
  const session = await visitorSession(db, token);
  if (!session) throw notFound();
  const email = input.email?.trim().toLowerCase() || null;
  if (email && email.length > 320) throw new AppError("invalid_visitor", 400, "A valid visitor name and email are required.");
  const changed = email !== session.contact_email;
  await db.execute(sql`
    update contacts set email = ${email}, email_notifications = ${email !== null},
      email_verified = case when ${changed} then false else email_verified end
    where id = ${session.contact_id}`);
  if (changed && session.conversation_id) await noteOwnerLookup(db, session.conversation_id);
  return { address: email, updates: email !== null, available: emailAvailable() };
}

// Opening the link in a reply email: a fresh session on the contact's own web identity, already pointed at the
// conversation the email was about, so the chat opens on it in whatever browser followed the link. Nothing else is
// reachable from it: the identity, the inbox and the conversation all have to agree with the signed claims.
export async function resumeVisitorSession(
  db: Database,
  input: { inboxSlug: string; conversationId: string; contactId: string },
): Promise<{ token: string; sessionId: string; expiresAt: Date }> {
  if (!input.conversationId) return askingVisitorSession(db, input);
  const rows = await db.execute(sql`
    select ci.id as identity_id, c.inbox_id from conversations c
    join inboxes i on i.id = c.inbox_id
    join channel_identities ci on ci.contact_id = c.contact_id and ci.inbox_id = c.inbox_id and ci.channel = 'web'
    where c.id = ${input.conversationId} and c.contact_id = ${input.contactId} and i.slug = ${input.inboxSlug.trim().toLowerCase()}
    order by ci.created_at limit 1`);
  const row = rows[0] as { identity_id: string; inbox_id: string } | undefined;
  if (!row) throw notFound();
  const token = randomBytes(32).toString("base64url");
  const sessionId = randomUUID();
  const expiresAt = new Date(Date.now() + VISITOR_SESSION_MS);
  await db.execute(sql`
    insert into visitor_sessions (id, inbox_id, channel_identity_id, conversation_id, token_digest, expires_at)
    values (${sessionId}, ${row.inbox_id}, ${row.identity_id}, ${input.conversationId}, ${sha256Hex(token)}, ${expiresAt.toISOString()}::timestamptz)`);
  return { token, sessionId, expiresAt };
}

// The same for somebody with no question yet (lib/client-door.ts): the conversation is made by their first message.
async function askingVisitorSession(db: Database, input: { inboxSlug: string; contactId: string }): Promise<{ token: string; sessionId: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const sessionId = randomUUID();
  const expiresAt = new Date(Date.now() + VISITOR_SESSION_MS);
  const made = await db.execute(sql`
    insert into visitor_sessions (id, inbox_id, channel_identity_id, token_digest, expires_at)
    select ${sessionId}::uuid, i.id, ci.id, ${sha256Hex(token)}, ${expiresAt.toISOString()}::timestamptz
    from channel_identities ci join inboxes i on i.id = ci.inbox_id
    where ci.contact_id = ${input.contactId} and ci.channel = 'web' and i.slug = ${input.inboxSlug.trim().toLowerCase()} and i.retired_at is null
    order by ci.created_at limit 1 returning id`);
  if (!made[0]) throw notFound();
  return { token, sessionId, expiresAt };
}

export async function stopReplyEmails(db: Database, input: { conversationId: string; contactId: string }): Promise<void> {
  await db.execute(sql`
    update contacts set email_notifications = false
    where id = ${input.contactId} and exists (select 1 from conversations where id = ${input.conversationId} and contact_id = ${input.contactId})`);
}

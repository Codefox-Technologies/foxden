import { createHash, randomUUID } from "node:crypto";
import type { GrowthHandover, GrowthHandoverResponse, GrowthSupportResponse } from "@codefox/shared/contracts/growth-culpeo.ts";
import { sql } from "drizzle-orm";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { appendIncomingMessage } from "@/lib/domain/incoming";

/**
 * Who handed it over and where it was written are a private note, which the person never sees.
 * It is always held by people, in an inbox on auto mode too: the person never wrote to support, so nothing goes to
 * them until someone here writes it.
 */

export const GROWTH_HANDOVER_WORDS = {
  noInbox: "Culpeo has no inbox open to put this in. Open one on Channels, then hand it over again.",
} as const;

/** The mention's id as a UUID, so `messages.request_id` carries it. */
function handoverRequestId(mentionId: string): string {
  const hash = createHash("sha1").update(`growth-handover:${mentionId}`).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

const conversationUrl = (id: string): string => `${config().BASE_URL.replace(/\/+$/, "")}/inbox?conversation=${encodeURIComponent(id)}`;

/** What support reads under the first message: who handed it over, where it was written, and how a reply travels. */
function handoverNote(input: GrowthHandover): string {
  const who = input.handle && input.handle !== input.name ? `${input.name} (${input.handle})` : input.name;
  return [
    `Handed over from marketing by ${input.staffName} (${input.staffEmail}).`,
    ...(input.note ? [input.note] : []),
    `${who} wrote this in public on ${input.source}: ${input.mentionUrl}`,
    `The item in marketing's inbox: ${input.itemUrl}`,
    input.email
      ? `A reply written here goes to ${input.email} by email.`
      : `No email address came with it, so a reply written here reaches nobody. Answer where they wrote, or ask ${input.staffName} for an address.`,
  ].join("\n\n");
}

/** Open the conversation a mention is handed over into, or answer the one it already opened. */
export async function handOverFromGrowth(db: Database, input: GrowthHandover): Promise<GrowthHandoverResponse> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const had = async (): Promise<GrowthHandoverResponse | null> => {
      const [row] = (await tx.execute(sql`
        select h.conversation_id, i.name from growth_handovers h
        join conversations c on c.id = h.conversation_id join inboxes i on i.id = c.inbox_id
        where h.mention_id = ${input.mentionId}`)) as unknown as Array<{ conversation_id: string; name: string }>;
      return row ? { ok: true, conversationId: row.conversation_id, url: conversationUrl(row.conversation_id), inbox: row.name, created: false } : null;
    };
    const before = await had();
    if (before) return before;
    // Lock order is inbox then conversation, as every other way in takes them (`lib/whatsapp/inbound.ts`). The lock
    // also makes two asks for one mention take turns, so the second finds the first's row below.
    const [inbox] = (await tx.execute(sql`
      select id, name from inboxes where retired_at is null order by created_at, id limit 1 for update`)) as unknown as Array<{ id: string; name: string }>;
    if (!inbox) return { ok: false, reason: "no_inbox", words: GROWTH_HANDOVER_WORDS.noInbox };
    const again = await had();
    if (again) return again;

    const contactId = randomUUID();
    const conversationId = randomUUID();
    // The address is as typed in Growth, never checked with the person: unverified, as a visitor's own is.
    await tx.execute(sql`insert into contacts (id, name, email, email_verified) values (${contactId}, ${input.name}, ${input.email}, false)`);
    // A web identity: the reply email's link opens the hosted chat on it (`resumeVisitorSession`).
    await tx.execute(sql`
      insert into channel_identities (id, inbox_id, contact_id, channel, external_id)
      values (${randomUUID()}, ${inbox.id}, ${contactId}, 'web', ${randomUUID()})`);
    const body = input.words.trim() || `Wrote in public on ${input.source}: ${input.mentionUrl}`;
    await tx.execute(sql`
      insert into conversations (id, inbox_id, contact_id, subject, preview, waiting_since, handled_by)
      values (${conversationId}, ${inbox.id}, ${contactId}, ${body.slice(0, 120)}, ${body}, now(), 'people')`);
    await tx.execute(sql`insert into growth_handovers (mention_id, conversation_id) values (${input.mentionId}, ${conversationId})`);
    // The channel-agnostic half every way in shares: the message, the audit line, Slack and the bell. The agent is
    // asked too and declines, because people hold this conversation.
    await appendIncomingMessage(tx, {
      conversationId, body, authorName: input.name, visitorSessionId: null, requestId: handoverRequestId(input.mentionId), isNew: true, reopened: false,
    });
    // The clock's own time, not the transaction's, so the note reads after their words and never beside them.
    const noteId = randomUUID();
    await tx.execute(sql`
      insert into messages (id, conversation_id, kind, body, author_name, request_id, created_at)
      values (${noteId}, ${conversationId}, 'note', ${handoverNote(input)}, ${input.staffName}, ${randomUUID()}::uuid, clock_timestamp())`);
    await tx.execute(sql`update conversations set version = version + 1, updated_at = now() where id = ${conversationId}`);
    // Who handed it over is in the note; the trail keeps the fact and the ids, never an address.
    await tx.execute(sql`
      insert into audit_events (id, conversation_id, action, details)
      values (${randomUUID()}, ${conversationId}, 'handed_over', ${JSON.stringify({ messageId: noteId, mentionId: input.mentionId, withEmail: input.email !== null })}::jsonb)`);
    return { ok: true, conversationId, url: conversationUrl(conversationId), inbox: inbox.name, created: true };
  });
}

/** Whether support is talking to this address: a conversation of theirs that is not resolved, and since when. */
export async function supportTalkingTo(db: Database, email: string): Promise<GrowthSupportResponse> {
  const [row] = (await db.execute(sql`
    select min(c.created_at) as since from conversations c
    join contacts ct on ct.id = c.contact_id
    where ct.email = ${email.trim().toLowerCase()} and c.status <> 'resolved'`)) as unknown as Array<{ since: Date | string | null }>;
  return row?.since ? { open: true, since: new Date(row.since).toISOString() } : { open: false, since: null };
}

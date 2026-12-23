import { randomUUID } from "node:crypto";
import { composeEmail } from "@codefox/shared/email/compose";
import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome";
import { productEmailBrand } from "@codefox/shared/email/shell";
import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { noteUndelivered } from "@/lib/domain/undelivered";
import { type EmailMessage, mailRefused, sendEmail } from "@/lib/email/transport";
import { AppError } from "@/lib/errors";
import { organisationName } from "@/lib/org";
import { getObject } from "@/lib/storage";
import { canReplyByEmail, inboxAddress, replyMailId } from "./config";

/** Written in the transaction of the reply, so one that rolls back sends nothing. */

export async function emailRecipient(tx: Database, conversationId: string, actorId: string): Promise<string | null> {
  const [row] = await tx.execute(sql`
    select ct.email, (select u.kind from users u where u.id = ${actorId}::uuid) as actor_kind,
      exists (select 1 from email_messages e join messages m on m.id = e.message_id
        where e.conversation_id = c.id and m.kind = 'incoming' and not e.automatic) as from_a_person
    from conversations c join contacts ct on ct.id = c.contact_id
    join channel_identities ci on ci.inbox_id = c.inbox_id and ci.contact_id = c.contact_id and ci.channel = 'email'
    where c.id = ${conversationId} limit 1`);
  if (!row) return null;
  if (row.actor_kind !== "person") throw new AppError("email_needs_a_person", 403, "A person sends every email reply. Leave a note or a draft for them instead.");
  if (!row.from_a_person) throw new AppError("email_automatic", 409, "A machine sent this email, so it is not answered.");
  if (!row.email) throw new AppError("email_no_address", 409, "This email names nobody to answer.");
  if (!canReplyByEmail() || !inboxAddress("any")) throw new AppError("email_unconfigured", 409, MAIL_OFF_COPY);
  return String(row.email);
}

export async function queueEmailReply(tx: Database, input: { conversationId: string; messageId: string; recipient: string }): Promise<void> {
  await tx.execute(sql`
    insert into email_deliveries (id, conversation_id, message_id, recipient)
    values (${randomUUID()}, ${input.conversationId}, ${input.messageId}, ${input.recipient})`);
}

const RETRY: RetryPolicy = { baseMs: 15_000, capMs: 30 * 60_000, jitter: 0.2 };
/** The mail service drops a repeat of one send for 24 hours, so nothing is tried past that. */
const GIVE_UP_MS = 23 * 60 * 60_000;

type Due = {
  id: string; conversation_id: string; message_id: string; recipient: string; attempts: number; age_ms: number;
  body: string; author_name: string; subject: string; inbox_id: string; inbox_name: string; slug: string;
};
export type ReplySender = (message: EmailMessage, displayName: string, options: { idempotencyKey: string; byPerson: true }) => Promise<unknown>;

/** Sends what is due, each conversation's replies in the order they were written. Returns how many it tried. */
export async function processEmailReplies(db: Database, send: ReplySender = (message, name, options) => sendEmail(message, name, process.env, fetch, options), limit = 5): Promise<number> {
  if (!canReplyByEmail()) return 0;
  let handled = 0;
  for (; handled < limit; handled++) {
    // A claim older than five minutes is a worker that died: the idempotency key makes sending it again safe.
    const [due] = (await db.execute(sql`
      with next as (
        select d.id from email_deliveries d
        where ((d.state in ('pending', 'failed') and d.next_attempt_at <= now()) or (d.state = 'sending' and d.locked_at < now() - interval '5 minutes'))
          and not exists (select 1 from email_deliveries p where p.conversation_id = d.conversation_id and p.state in ('pending', 'sending', 'failed') and (p.created_at, p.id) < (d.created_at, d.id))
        order by d.created_at limit 1 for update skip locked)
      update email_deliveries d set state = 'sending', locked_at = now(), attempts = d.attempts + 1
      from next, conversations c, inboxes i, messages m
      where d.id = next.id and c.id = d.conversation_id and i.id = c.inbox_id and m.id = d.message_id
      returning d.id, d.conversation_id, d.message_id, d.recipient, d.attempts, extract(epoch from (now() - d.created_at)) * 1000 as age_ms,
        m.body, m.author_name, c.subject, i.id as inbox_id, i.name as inbox_name, i.slug`)) as unknown as Due[];
    if (!due) break;
    await attempt(db, due, send);
  }
  return handled;
}

async function attempt(db: Database, due: Due, send: ReplySender): Promise<void> {
  const replyTo = inboxAddress(due.slug);
  try {
    if (!replyTo) throw new Error("email_unconfigured");
    const ownId = replyMailId(due.id, replyTo.slice(replyTo.lastIndexOf("@") + 1));
    // Known before it is sent, so an answer that comes back at once finds its conversation.
    await db.execute(sql`
      insert into email_messages (inbox_id, mail_id, conversation_id, message_id)
      values (${due.inbox_id}, ${ownId}, ${due.conversation_id}, ${due.message_id}) on conflict do nothing`);
    await send(await letter(db, due, { ownId, replyTo }), organisationName(), { idempotencyKey: `culpeo-reply-${due.id}`, byPerson: true });
    await sent(db, due.id);
  } catch (error) {
    // It took this very reply before and only the answer was lost.
    if (error instanceof Error && error.message === "email_rejected_409") return sent(db, due.id);
    const code = error instanceof Error && /^[a-z0-9_]{1,64}$/.test(error.message) ? error.message : "send_failed";
    if (mailRefused(code) || Number(due.age_ms) > GIVE_UP_MS) return giveUp(db, due, code);
    await db.execute(sql`
      update email_deliveries set state = 'failed', locked_at = null, last_error = ${code},
        next_attempt_at = now() + ${`${Math.round(retryDelayMs(RETRY, due.attempts) / 1000)} seconds`}::interval where id = ${due.id}`);
  }
}

async function sent(db: Database, id: string): Promise<void> {
  await db.execute(sql`update email_deliveries set state = 'sent', sent_at = now(), locked_at = null, last_error = null where id = ${id}`);
}

async function letter(db: Database, due: Due, { ownId, replyTo }: { ownId: string; replyTo: string }): Promise<EmailMessage> {
  // Only what was there when the reply was written, so every try is the same mail whatever has come since.
  const ids = (await db.execute(sql`
    select e.mail_id, m.kind from email_messages e join messages m on m.id = e.message_id
    where e.conversation_id = ${due.conversation_id} and m.created_at < (select created_at from messages where id = ${due.message_id}) and e.mail_id <> ${ownId} and e.mail_id not like 'none.%' and not e.automatic
    order by m.created_at desc, m.id desc limit 20`)) as unknown as Array<{ mail_id: string; kind: string }>;
  const answered = ids.find((one) => one.kind === "incoming");
  const files = (await db.execute(sql`
    select storage_key, content_type, filename from message_attachments where message_id = ${due.message_id} order by created_at, id`)) as unknown as Array<{ storage_key: string; content_type: string; filename: string | null }>;
  const { html, text } = composeEmail({
    brand: productEmailBrand("communications", { name: organisationName() }),
    preheader: due.body.replace(/\s+/g, " ").slice(0, 110),
    title: /^re:/i.test(due.subject) ? due.subject : `Re: ${due.subject}`,
    body: [...due.body.split(/\n{2,}/), { note: `${due.author_name}, ${due.inbox_name}` }],
    footer: ["Reply to this email to answer."],
  });
  return {
    to: due.recipient,
    subject: /^re:/i.test(due.subject) ? due.subject : `Re: ${due.subject}`,
    html, text, replyTo,
    headers: {
      "Message-ID": `<${ownId}>`,
      ...(answered ? { "In-Reply-To": `<${answered.mail_id}>` } : {}),
      ...(ids.length ? { References: ids.map((one) => `<${one.mail_id}>`).reverse().join(" ") } : {}),
    },
    attachments: await Promise.all(files.map(async (file, i) => ({
      filename: file.filename ?? `image-${i + 1}.${file.content_type.split("/")[1] ?? "bin"}`, content: await getObject(file.storage_key),
    }))),
  };
}

/** The customer never got it: the conversation says so in a note and waits for somebody again. */
async function giveUp(db: Database, due: Due, code: string): Promise<void> {
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await noteUndelivered(tx, {
      conversationId: due.conversation_id, messageId: due.message_id, action: "email_reply_failed", reason: code,
      note: `The last reply was not delivered to ${due.recipient}: the mail service did not take it. Check the address, or reach them another way.`,
    });
    await tx.execute(sql`update email_deliveries set state = 'dead', locked_at = null, last_error = ${code} where id = ${due.id}`);
  });
}

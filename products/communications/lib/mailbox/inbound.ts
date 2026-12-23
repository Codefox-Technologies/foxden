import { randomUUID } from "node:crypto";
import { verifyMailgunSignature } from "@codefox/shared/email/mailgun-inbound.ts";
import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { appendIncomingMessage } from "@/lib/domain/incoming";
import { readRawBody } from "@/lib/http/body";
import { deleteObject, getObject, putObject } from "@/lib/storage";
import { isOwnReply, mailbox, slugOf } from "./config";
import { LookupFailed, type Mail, readMail, type Resolver } from "./read";

/** Mailgun asks again after any answer but 200 and 406, so 406 is for what no retry can mend. */

/** Mailgun takes at most 25 MB; its form around the mail adds a little. */
const MAX_BYTES = 26 * 1024 * 1024;
const MAX_ATTEMPTS = 5;
/** The store or the database being down says nothing about the mail: tried for a day before anybody is asked to look. */
const OUTAGE_MS = 24 * 60 * 60_000;
/** The mail itself could not be read. */
class Unreadable extends Error {}
const RETRY: RetryPolicy = { baseMs: 15_000, capMs: 10 * 60_000, jitter: 0.2 };

const answer = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store" } });
const rawKey = (id: string) => `inbound-email/${id}`;

export async function acceptMail(db: Database, request: Request): Promise<Response> {
  const on = mailbox();
  if (!on) return answer(404);
  // Before the body: the signature is inside it, so anybody can make this read a large one.
  if (!rateLimit("support-email", firstHopClientIp(request) ?? "unknown", { max: 300, windowMs: 60_000 })) return answer(429);
  const raw = await readRawBody(request, MAX_BYTES);
  if (!raw) return answer(413);
  let form: FormData;
  try {
    form = await new Response(new Uint8Array(raw), { headers: { "content-type": request.headers.get("content-type") ?? "" } }).formData();
  } catch {
    return answer(403);
  }
  const field = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value : null;
  };
  const token = field("token");
  if (!verifyMailgunSignature({ timestamp: field("timestamp"), token, signature: field("signature") }, on.signingKey)) return answer(403);
  const mime = field("body-mime");
  const slugs = (field("recipient") ?? "").split(",").map((address) => slugOf(address, on.domain)).filter((slug): slug is string => slug !== null);
  // Not a whole mail (a route that forwards without /mime), or for an address no inbox has.
  if (!mime || slugs.length === 0) return answer(406);
  const inboxes = await db.execute(sql`select id from inboxes where slug in (${sql.join(slugs.map((slug) => sql`${slug}`), sql`, `)})`);
  if (!inboxes.length) return answer(406);
  const [seen] = await db.execute(sql`select 1 from email_inbound where provider_token = ${token}`);
  if (seen) return answer(406);
  // One for each inbox it was sent to.
  const mails = inboxes.map((inbox) => ({ id: randomUUID(), inboxId: String(inbox.id) }));
  const keys = mails.map((one) => rawKey(one.id));
  try {
    // The file first: a row never points at a mail that was not kept.
    for (const key of keys) await putObject(key, Buffer.from(mime, "utf8"));
    const kept = await db.execute(sql`
      insert into email_inbound (id, inbox_id, provider_token) values ${sql.join(mails.map((one) => sql`(${one.id}, ${one.inboxId}, ${token})`), sql`, `)}
      on conflict (provider_token, inbox_id) do nothing returning id`);
    if (kept.length) return answer(200);
    await drop(keys);
    return answer(406);
  } catch (error) {
    // Mailgun asks again for hours, so the mail is not lost; somebody has to see why it is not taken.
    console.error("support_email_not_kept:", error instanceof Error ? error.message.slice(0, 200) : "unknown");
    await drop(keys);
    return answer(503);
  }
}

type Row = { id: string; inbox_id: string; attempts: number; age_ms: number };
type Applied = { state: "done" | "ignored"; outcome: string };

/** The worker's side: reads what is due, one mail at a time. Returns how many it took. */
export async function processMail(db: Database, options: { limit?: number; resolver?: Resolver } = {}): Promise<number> {
  let handled = 0;
  for (; handled < (options.limit ?? 5); handled++) {
    // Claimed for five minutes, so two workers never read one, and a worker that dies leaves it to the next.
    const [row] = (await db.execute(sql`
      update email_inbound set attempts = attempts + 1, next_attempt_at = now() + interval '5 minutes'
      where id = (select id from email_inbound where state = 'pending' and next_attempt_at <= now() order by received_at, id limit 1 for update skip locked)
      returning id, inbox_id, attempts, extract(epoch from (now() - received_at)) * 1000 as age_ms`)) as unknown as Row[];
    if (!row) break;
    await take(db, row, options.resolver);
  }
  return handled;
}

async function take(db: Database, row: Row, resolver: Resolver | undefined): Promise<void> {
  const stored: string[] = [];
  try {
    const raw = await getObject(rawKey(row.id));
    const mail = await readMail(raw, { resolver, lookupsLeft: row.attempts < MAX_ATTEMPTS }).catch((error: unknown) => {
      throw error instanceof LookupFailed ? error : new Unreadable();
    });
    const files = await storeFiles(mail, stored);
    const applied = await db.transaction(async (transaction) => {
      const tx = transaction as unknown as Database;
      const result = await apply(tx, row, mail, files);
      await tx.execute(sql`update email_inbound set state = ${result.state}, outcome = ${result.outcome}, processed_at = now() where id = ${row.id}`);
      return result;
    });
    if (applied.state === "ignored") await drop(stored);
    await drop([rawKey(row.id)]);
  } catch (error) {
    await drop(stored);
    const last = error instanceof Unreadable || error instanceof LookupFailed ? row.attempts >= MAX_ATTEMPTS : Number(row.age_ms) > OUTAGE_MS;
    const wait = `${Math.round(retryDelayMs(RETRY, row.attempts) / 1000)} seconds`;
    const outcome = error instanceof LookupFailed ? "lookup_failed" : error instanceof Unreadable ? "read_failed" : "not_filed";
    // One that cannot be read keeps its file for the sweep's thirty days, and a conversation of its own says it came.
    await db.transaction(async (transaction) => {
      const tx = transaction as unknown as Database;
      await tx.execute(sql`
        update email_inbound set state = ${last ? "failed" : "pending"}, outcome = ${outcome},
          next_attempt_at = now() + ${wait}::interval, processed_at = ${last ? sql`now()` : sql`null`} where id = ${row.id}`);
      if (last) await apply(tx, row, UNREAD, []);
    });
    console.error(`support_email_${last ? "failed" : "retry"}: ${row.id}`);
  }
}

/** What stands in the inbox for a mail that never could be read: somebody wrote, and nobody here saw what. */
const UNREAD: Mail = {
  mailId: null, answers: [], from: null, subject: "An email that could not be read", automatic: false, verified: false, files: [],
  body: "An email came to this address and Culpeo could not read it. Its sender got no answer. Whoever runs the server can find the original, kept for 30 days.",
};

const drop = (keys: string[]) => Promise.all(keys.map((key) => deleteObject(key).catch(() => console.warn("support_email_file_not_deleted"))));

type Stored = { id: string; key: string; contentType: string; size: number; filename: string };

async function storeFiles(mail: Mail, stored: string[]): Promise<Stored[]> {
  const files: Stored[] = [];
  for (const file of mail.files) {
    const id = randomUUID();
    const key = `message-attachments/${id}`;
    stored.push(key);
    await putObject(key, file.bytes);
    files.push({ id, key, contentType: file.contentType, size: file.bytes.length, filename: file.filename });
  }
  return files;
}

/**
 * A sender whose domain signed the mail is the person with that address. Any other is only somebody using it, and
 * gets a contact of their own, never let into the real person's conversation.
 */
async function apply(tx: Database, row: Row, mail: Mail, files: Stored[]): Promise<Applied> {
  const mailId = mail.mailId ?? `none.${row.id}`;
  if (isOwnReply(mailId)) return { state: "ignored", outcome: "own_mail" };
  // Inbox, then conversation: the order every other writer takes.
  await tx.execute(sql`select id from inboxes where id = ${row.inbox_id} for update`);
  // A mail that names nobody to answer is still read.
  const name = mail.from?.name ?? mail.from?.address ?? "Unknown sender";
  const contactId = await contactFor(tx, row, { address: mail.from?.address ?? null, name, verified: mail.verified });
  // The same mail again. Asked per sender: somebody else using its id must not keep the real one out.
  if ((await tx.execute(sql`
    select 1 from email_messages e join conversations c on c.id = e.conversation_id
    where e.inbox_id = ${row.inbox_id} and e.mail_id = ${mailId} and c.contact_id = ${contactId}`)).length) return { state: "ignored", outcome: "already_applied" };
  const [thread] = mail.answers.length ? await tx.execute(sql`
    select c.id, c.status from email_messages e join conversations c on c.id = e.conversation_id
    where e.inbox_id = ${row.inbox_id} and c.contact_id = ${contactId} and e.mail_id in (${sql.join(mail.answers.map((id) => sql`${id}`), sql`, `)})
    order by e.created_at desc limit 1 for update of c`) : [];
  const conversationId = thread ? String(thread.id) : randomUUID();
  if (!thread) {
    // Always people's: the agent drafts here when somebody asks it to, and never answers.
    await tx.execute(sql`
      insert into conversations (id, inbox_id, contact_id, subject, preview, waiting_since, handled_by)
      values (${conversationId}, ${row.inbox_id}, ${contactId}, ${mail.subject || mail.body.slice(0, 120)}, ${mail.body}, ${mail.automatic ? null : sql`now()`}, 'people')`);
  }
  const messageId = mail.automatic
    ? await appendAutomatic(tx, { conversationId, body: mail.body, authorName: name })
    : (await appendIncomingMessage(tx, {
        conversationId, body: mail.body, authorName: name, visitorSessionId: null, requestId: randomUUID(),
        isNew: !thread, reopened: thread?.status === "resolved", agentAnswers: false, senderChecked: mail.verified,
      })).messageId;
  for (const file of files) {
    await tx.execute(sql`
      insert into message_attachments (id, message_id, storage_key, content_type, byte_size, filename)
      values (${file.id}, ${messageId}, ${file.key}, ${file.contentType}, ${file.size}, ${file.filename})`);
  }
  await tx.execute(sql`
    insert into email_messages (inbox_id, mail_id, conversation_id, message_id, automatic)
    values (${row.inbox_id}, ${mailId}, ${conversationId}, ${messageId}, ${mail.automatic})`);
  return { state: "done", outcome: mail.automatic ? "automatic" : thread ? "appended" : "opened" };
}

async function contactFor(tx: Database, row: Row, sender: { address: string | null; name: string; verified: boolean }): Promise<string> {
  const inboxId = row.inbox_id;
  const identity = sender.verified ? sender.address! : sender.address ? `unverified:${sender.address}` : `unknown:${row.id}`;
  const [known] = await tx.execute(sql`select contact_id from channel_identities where inbox_id = ${inboxId} and channel = 'email' and external_id = ${identity}`);
  if (known) return String(known.contact_id);
  const contactId = randomUUID();
  // No "you have a new reply" mails (`lib/email/reply-notifications.ts`): the reply itself is the email.
  await tx.execute(sql`
    insert into contacts (id, name, email, email_verified, email_notifications)
    values (${contactId}, ${sender.name}, ${sender.address}, ${sender.verified}, false)`);
  await tx.execute(sql`
    insert into channel_identities (id, inbox_id, contact_id, channel, external_id)
    values (${randomUUID()}, ${inboxId}, ${contactId}, 'email', ${identity})`);
  return contactId;
}

/** A machine's mail is read by whoever opens the conversation. It keeps nobody waiting, reopens nothing and tells nobody. */
async function appendAutomatic(tx: Database, input: { conversationId: string; body: string; authorName: string }): Promise<string> {
  const messageId = randomUUID();
  await tx.execute(sql`
    insert into messages (id, conversation_id, kind, body, author_name, request_id)
    values (${messageId}, ${input.conversationId}, 'incoming', ${input.body}, ${input.authorName}, ${randomUUID()}::uuid)`);
  await tx.execute(sql`update conversations set version = version + 1 where id = ${input.conversationId}`);
  await tx.execute(sql`
    insert into audit_events (id, conversation_id, action, details)
    values (${randomUUID()}, ${input.conversationId}, 'automatic_email_received', ${JSON.stringify({ messageId })}::jsonb)`);
  return messageId;
}

const KEEP = sql`interval '30 days'`;

/** Deletes what is settled and thirty days old, with the file where one is left: a mail that could not be read keeps its own. */
export async function sweepMail(db: Database): Promise<number> {
  const old = await db.execute(sql`delete from email_inbound where state <> 'pending' and processed_at < now() - ${KEEP} returning id`);
  await drop(old.map((row) => rawKey(String(row.id))));
  return old.length;
}

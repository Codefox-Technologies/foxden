import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { contacts, enrolments, outreachDomains, outreachMailboxes, outreachMessages, users, type OutreachMessageRow, type OutreachReplyLabel } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { managerIds, tellPerson } from "@/lib/notifications/tell";
import { mustAsk } from "@/lib/outward/hold";
import { stopFor, type StopBy } from "./engine/stop";
import { replyPrint } from "./fingerprint";
import { composeOutreach, replySubject } from "./mail/compose";
import { OutreachMailError, type MailboxProvider, type MailboxRef } from "./mail/provider";
import { replyLabelled } from "./activity";
import { noToAllEmail } from "./no";
import { providerFor } from "./mail/providers";
import { stopUrl } from "./tokens";
import { CHANGED_SINCE, REPLY_WORDS } from "./words";

/**
 * An answer goes in the thread from the same mailbox, with no foot (a reply in a conversation the person
 * started is not a cold message; the stop address stays in the headers). It goes at once only from the
 * mailbox's owner or a manager; anyone else's, and a tool's while the hold is on, waits for them, bound
 * to the reply print. "They said no: stop all email" is never held.
 */

export const REPLY_LABELS: readonly OutreachReplyLabel[] = ["interested", "not_now", "wrong_person", "left_alone", "other"];
export const INBOX_KINDS = ["reply", "stop_request", "unmatched"] as const;

export interface ReplyDeps {
  now?: Date;
  provider?: (m: MailboxRef) => MailboxProvider | null;
}

async function incoming(dbx: DbOrTx, messageId: string, lock = false): Promise<OutreachMessageRow | null> {
  const q = dbx.select().from(outreachMessages).where(and(eq(outreachMessages.id, messageId), eq(outreachMessages.direction, "in")));
  const [row] = lock ? await q.for("update") : await q;
  return row ?? null;
}

async function mailboxOf(dbx: DbOrTx, mailboxId: string | null) {
  if (!mailboxId) return null;
  const [m] = await dbx
    .select({ id: outreachMailboxes.id, address: outreachMailboxes.address, provider: outreachMailboxes.provider, ownerId: outreachMailboxes.ownerId, signature: outreachMailboxes.signature, ownerName: users.name, domain: outreachDomains.domain, state: outreachMailboxes.state })
    .from(outreachMailboxes)
    .innerJoin(users, eq(users.id, outreachMailboxes.ownerId))
    .innerJoin(outreachDomains, eq(outreachDomains.id, outreachMailboxes.domainId))
    .where(eq(outreachMailboxes.id, mailboxId));
  return m ?? null;
}

/** Its owner, or a manager. */
const sendsFrom = (by: User, ownerId: string): boolean => by.kind !== "agent" && (by.id === ownerId || by.role === "admin");

export async function labelReply(db: Db, by: User, messageId: string, label: OutreachReplyLabel, via: "screen" | "tool" = "screen"): Promise<Refused | { label: OutreachReplyLabel } | { label: null; stopped: number; unverified: true; words: string }> {
  if (!REPLY_LABELS.includes(label)) return { error: REPLY_WORDS.label };
  const row = await incoming(db, messageId);
  if (!row) return { error: REPLY_WORDS.notFound };
  if (label === "left_alone") {
    const done = await leaveAlone(db, by, { messageId }, new Date(), via);
    if ("error" in done) return done;
    // Not verified, through a tool or an agent: stopped, and the label waits for a person on screen.
    if ("unverified" in done) return { label: null, ...done };
    return { label };
  }
  // The studio's label never lifts a stop: a reply a person left alone stays so.
  if (row.label === "left_alone") return { error: REPLY_WORDS.leftAloneStays };
  await db.transaction(async (tx) => {
    await tx.update(outreachMessages).set({ label, labelledBy: by.id }).where(eq(outreachMessages.id, messageId));
    await replyLabelled(tx, messageId, label);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.reply_labelled", targetType: "outreach_message", targetId: messageId, meta: { label } });
  });
  return { label };
}

export async function assignReply(db: Db, by: User, messageId: string, userId: string | null): Promise<Refused | { assignedTo: string | null }> {
  const row = await incoming(db, messageId);
  if (!row) return { error: REPLY_WORDS.notFound };
  if (userId) {
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId));
    if (!u) return { error: REPLY_WORDS.noSuchPerson };
  }
  await db.transaction(async (tx) => {
    await tx.update(outreachMessages).set({ assignedTo: userId }).where(eq(outreachMessages.id, messageId));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.reply_assigned", targetType: "outreach_message", targetId: messageId });
    if (userId !== row.assignedTo) await tellPerson(tx, userId, { topic: "replies", tone: "accent", title: `${by.name || "A person"} gave you a reply from ${row.fromAddress ?? "someone"}`, href: inboxHref(messageId), groupKey: `outreach-given:${messageId}` }, by.id);
  });
  return { assignedTo: userId };
}

export async function setReplyStatus(db: Db, by: User, messageId: string, status: "open" | "done", now: Date = new Date()): Promise<Refused | { status: "open" | "done" }> {
  const row = await incoming(db, messageId);
  if (!row) return { error: REPLY_WORDS.notFound };
  await db.transaction(async (tx) => {
    await tx.update(outreachMessages).set(status === "done" ? { status, handledBy: by.id, handledAt: now } : { status, handledBy: null, handledAt: null }).where(eq(outreachMessages.id, messageId));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.reply_status", targetType: "outreach_message", targetId: messageId, meta: { status } });
  });
  return { status };
}

/** Nothing is sent. */
export async function draftOutreachReply(db: Db, by: User, messageId: string, text: string, now: Date = new Date()): Promise<Refused | { draft: true }> {
  const words = text.trim();
  if (!words || words.length > 5000) return { error: REPLY_WORDS.text };
  const row = await incoming(db, messageId);
  if (!row) return { error: REPLY_WORDS.notFound };
  if (row.draft?.state === "waiting") return { error: REPLY_WORDS.waits };
  await db.update(outreachMessages).set({ draft: { text: words, print: null, asked_by: by.id, asked_at: now.toISOString(), note: null, state: "draft" } }).where(eq(outreachMessages.id, messageId));
  return { draft: true };
}

const inboxHref = (messageId: string): string => `/inbox?queue=outreach&open=${encodeURIComponent(messageId)}`;

export function printOf(row: OutreachMessageRow, text: string): string {
  return replyPrint({ text: text.trim(), mailboxId: row.mailboxId ?? "", to: (row.fromAddress ?? "").toLowerCase(), inReplyTo: row.messageId ?? "" });
}

/**
 * The mailbox's owner or a manager on screen: it goes now. Anyone else on screen, and any tool while the
 * hold is on: it waits, bound to its print, for the owner's or a manager's release.
 */
export async function sendOutreachReply(db: Db, by: User, messageId: string, input: { text: string; note?: string | null }, via: "screen" | "tool", deps: ReplyDeps = {}): Promise<Refused | { sent: true } | { waiting: true; print: string }> {
  const now = deps.now ?? new Date();
  const text = input.text.trim();
  if (!text || text.length > 5000) return { error: REPLY_WORDS.text };
  if (typeof input.note === "string" && input.note.length > 500) return { error: REPLY_WORDS.note };
  const row = await incoming(db, messageId);
  if (!row || !row.fromAddress) return { error: REPLY_WORDS.notFound };
  const mailbox = await mailboxOf(db, row.mailboxId);
  if (!mailbox) return { error: REPLY_WORDS.noMailbox };
  const asks = !sendsFrom(by, mailbox.ownerId) || (via === "tool" && (await mustAsk(db, by, "tool")));
  if (asks) {
    const print = printOf(row, text);
    await db.transaction(async (tx) => {
      await tx.update(outreachMessages).set({ draft: { text, print, asked_by: by.id, asked_at: now.toISOString(), note: input.note ?? null, state: "waiting" } }).where(eq(outreachMessages.id, messageId));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.reply_asked", targetType: "outreach_message", targetId: messageId, meta: { via } });
      for (const id of new Set([mailbox.ownerId, ...(await managerIds(tx))])) await tellPerson(tx, id, { topic: "asks", tone: "accent", title: `${by.name || "An assistant"} asks to answer a reply from ${mailbox.address}`, body: input.note || "It waits for you: send it, or send it back with a note.", href: inboxHref(messageId), groupKey: `outreach-reply:${messageId}:ask` });
    });
    return { waiting: true, print };
  }
  return goOut(db, by, row, mailbox, text, deps.provider, now);
}

/** Against the print they read. Never a tool's. */
export async function releaseReply(db: Db, by: User, messageId: string, print: unknown, deps: ReplyDeps = {}): Promise<Refused | { sent: true }> {
  const now = deps.now ?? new Date();
  const row = await incoming(db, messageId);
  if (!row || row.draft?.state !== "waiting") return { error: REPLY_WORDS.nothingWaits };
  const mailbox = await mailboxOf(db, row.mailboxId);
  if (!mailbox) return { error: REPLY_WORDS.noMailbox };
  if (!sendsFrom(by, mailbox.ownerId)) return { error: REPLY_WORDS.release };
  if (typeof print !== "string" || !print) return { error: REPLY_WORDS.print };
  if (print !== printOf(row, row.draft.text) || print !== row.draft.print) return { error: CHANGED_SINCE.reply };
  const askedBy = row.draft.asked_by;
  const done = await goOut(db, by, row, mailbox, row.draft.text, deps.provider, now);
  if (!("error" in done)) await tellPerson(db, askedBy, { topic: "answers", tone: "success", title: `${by.name || "A person"} sent your answer from ${mailbox.address}`, href: inboxHref(messageId), groupKey: `outreach-reply:${messageId}:answer` }, by.id);
  return done;
}

/** With a note for whoever asked. */
export async function sendBackReply(db: Db, by: User, messageId: string, note: string | null): Promise<Refused | { sentBack: true }> {
  const row = await incoming(db, messageId);
  if (!row || row.draft?.state !== "waiting") return { error: REPLY_WORDS.nothingWaits };
  const mailbox = await mailboxOf(db, row.mailboxId);
  if (!mailbox || !sendsFrom(by, mailbox.ownerId)) return { error: REPLY_WORDS.release };
  await db.transaction(async (tx) => {
    await tx.update(outreachMessages).set({ draft: { ...row.draft!, state: "draft", print: null, note } }).where(eq(outreachMessages.id, messageId));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.reply_sent_back", targetType: "outreach_message", targetId: messageId });
    await tellPerson(tx, row.draft!.asked_by, { topic: "answers", tone: "warning", title: `${by.name || "A person"} sent back your answer from ${mailbox.address}`, body: note, href: inboxHref(messageId), groupKey: `outreach-reply:${messageId}:answer` }, by.id);
  });
  return { sentBack: true };
}

async function goOut(db: Db, by: User, row: OutreachMessageRow, mailbox: NonNullable<Awaited<ReturnType<typeof mailboxOf>>>, text: string, provider: ReplyDeps["provider"], now: Date): Promise<Refused | { sent: true }> {
  if (mailbox.state !== "active") return { error: REPLY_WORDS.mailboxNotActive };
  const door = (provider ?? providerFor)({ id: mailbox.id, address: mailbox.address, provider: mailbox.provider });
  if (!door) return { error: REPLY_WORDS.noDoor };
  const ownId = `<${newId("oms")}@${mailbox.domain}>`;
  const raw = await composeOutreach({
    from: { name: mailbox.ownerName ?? mailbox.address, address: mailbox.address },
    to: row.fromAddress!,
    subject: replySubject(row.subject ?? ""),
    messageId: ownId,
    inReplyTo: row.messageId,
    references: row.messageId ? [row.messageId] : [],
    body: text,
    signature: mailbox.signature.trim() || (mailbox.ownerName ?? ""),
    foot: [],
    stopUrl: row.contactId ? stopUrl(row.contactId) : null,
    date: now,
  });
  let sent;
  try {
    sent = await door.send(raw, { messageId: ownId, threadId: row.providerThread });
  } catch (err) {
    // Never sent twice blind: a send whose outcome is unclear is looked for in Sent, and else left to a
    // person.
    const found = err instanceof OutreachMailError && err.failure !== "unclear" ? null : await door.findSent(ownId).catch(() => null);
    if (!found) return { error: err instanceof OutreachMailError && err.failure !== "unclear" ? REPLY_WORDS.refused : REPLY_WORDS.unclear };
    sent = found;
  }
  await db.transaction(async (tx) => {
    await tx.insert(outreachMessages).values({ id: ownId.slice(1, ownId.indexOf("@")), mailboxId: mailbox.id, enrolmentId: row.enrolmentId, contactId: row.contactId, direction: "out", kind: "member_reply", messageId: ownId, inReplyTo: row.messageId, providerId: sent.providerId, providerThread: sent.threadId, fromAddress: mailbox.address, toAddress: row.fromAddress, subject: replySubject(row.subject ?? ""), text, at: now });
    await tx.update(outreachMessages).set({ status: "done", handledBy: by.id, handledAt: now, draft: null }).where(eq(outreachMessages.id, row.id));
    // A member's reply to someone who wrote: outside the day's cap, counted apart.
    await tx.execute(sql`UPDATE outreach_mailbox_days SET conversation = conversation + 1 WHERE mailbox_id = ${mailbox.id} AND day = ${now.toISOString().slice(0, 10)}`);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.reply_sent", targetType: "outreach_message", targetId: row.id });
  });
  return { sent: true };
}

/** `unverified`: the list and Fennec wait for a person on screen. */
export type LeftAlone = { stopped: number } | { stopped: number; unverified: true; words: string };

/**
 * Every enrolment of theirs stops and the address goes on the do-not-mail list, as an outreach opt-out,
 * so Fennec's unsubscribe is written too.
 */
export async function leaveAlone(db: Db, by: User, target: { messageId: string } | { contactId: string }, now: Date = new Date(), via: "screen" | "tool" = "screen"): Promise<Refused | LeftAlone> {
  return db.transaction(async (tx) => {
    let contactId: string | null = null;
    let enrolmentId: string | null = null;
    let from: string | null = null;
    let address: string | null = null;
    // The sender could not be verified, through a tool or an agent: the person is stopped (stopping is never
    // held), but the do-not-mail entry and Fennec's unsubscribe wait for a person on screen, so the reply is
    // not labelled and its button stays there for them.
    let held = false;
    if ("messageId" in target) {
      const row = await incoming(tx, target.messageId, true);
      if (!row) return { error: REPLY_WORDS.notFound };
      contactId = row.contactId;
      enrolmentId = row.enrolmentId;
      from = row.fromAddress;
      address = row.fromAddress?.toLowerCase() ?? null;
      held = row.unverified && (via === "tool" || by.kind === "agent");
      if (!held) {
        await tx.update(outreachMessages).set({ label: "left_alone", labelledBy: by.id }).where(eq(outreachMessages.id, row.id));
        await replyLabelled(tx, row.id, "left_alone");
      }
    } else contactId = target.contactId;
    if (contactId) {
      const [c] = await tx.select({ email: contacts.normalizedEmail }).from(contacts).where(eq(contacts.id, contactId));
      if (!c && !address) return { error: REPLY_WORDS.notFound };
      address = c?.email ?? address;
    }
    if (!address) return { error: REPLY_WORDS.notFound };
    const who: StopBy = { userId: by.id, via: via === "tool" || by.kind === "agent" ? "tool" : "screen" };
    const stopped = held ? (await stopFor(tx, contactId ? { contactId } : { address }, "opted_out", who, { at: now })).stopped.length : (await noToAllEmail(tx, { contactId, enrolmentId, from }, who, { at: now })).stopped;
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.left_alone", targetType: contactId ? "contact" : "outreach_message", targetId: contactId ?? ("messageId" in target ? target.messageId : ""), meta: { stopped, ...(held ? { unverified: true } : {}) } });
    if (held) return { stopped, unverified: true, words: REPLY_WORDS.confirmOnScreen };
    return { stopped };
  });
}

/** Newest last, for a person or everyone (`who`). */
export async function listReplies(dbx: DbOrTx, opts: { id?: string; assignedTo?: string | null; status?: "open" | "done"; label?: OutreachReplyLabel; mailboxId?: string; limit?: number }) {
  return dbx
    .select({ message: outreachMessages, contactName: contacts.firstName, sequenceId: enrolments.sequenceId })
    .from(outreachMessages)
    .leftJoin(contacts, eq(contacts.id, outreachMessages.contactId))
    .leftJoin(enrolments, eq(enrolments.id, outreachMessages.enrolmentId))
    .where(
      and(
        eq(outreachMessages.direction, "in"),
        inArray(outreachMessages.kind, [...INBOX_KINDS]),
        ...(opts.id ? [eq(outreachMessages.id, opts.id)] : [eq(outreachMessages.status, opts.status ?? "open")]),
        ...(opts.assignedTo !== undefined ? [opts.assignedTo === null ? isNull(outreachMessages.assignedTo) : eq(outreachMessages.assignedTo, opts.assignedTo)] : []),
        ...(opts.label ? [eq(outreachMessages.label, opts.label)] : []),
        ...(opts.mailboxId ? [eq(outreachMessages.mailboxId, opts.mailboxId)] : []),
      ),
    )
    .orderBy(outreachMessages.at)
    .limit(opts.limit ?? 200);
}

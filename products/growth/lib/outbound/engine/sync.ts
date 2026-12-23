import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { decideAccess } from "@/lib/access/feed";
import { writeAudit } from "@/lib/audit/write";
import type { Db, DbOrTx } from "@/lib/db/client";
import { jobOutbox, outreachMailboxDays, outreachMailboxes, outreachMessages, type OutreachMessageKind, type OutreachMessageRow } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { countOnDay } from "../allowance";
import { mailboxProvider, pauseMailboxesFor, tellAboutMailbox } from "../mailboxes";
import { SYNC_WORDS } from "../mail-words";
import { openOutreachSecret } from "../mail/box";
import { classifyOutreachMessage, type OutreachClassified } from "../mail/classify";
import { OUTREACH_MESSAGE_HANDLER, type OutreachMessageHandler } from "../mail/handlers";
import { matchMessage } from "../mail/match";
import { OutreachMailError, type ReadMessage } from "../mail/provider";
import { getOutreachSettings } from "../settings";
import { utcDay } from "../ramp";

/**
 * Each message is stored once (the `(mailbox, provider id)` key) and acted on in its own transaction; the cursor
 * moves only once every message read has committed, so a crash re-reads, and a re-read stores nothing twice. A read
 * that fails leaves the cursor; three in a row pause the mailbox with `connection`.
 */

export const SYNC_EVERY_MS = 30_000;
export const SYNC_FAILURES_TO_PAUSE = 3;
const KIND = "outbound.mailbox_sync" as const;

/**
 * A paused mailbox is still read (replies still come in), unless its reads failed three times: that waits for a
 * reconnect or a manager's Resume.
 */
const readable = (m: { state: string; pausedReason: string | null; removedAt: Date | null; syncFailures: number }) =>
  !m.removedAt && (m.state === "active" || (m.state === "paused" && m.pausedReason !== "connection" && m.syncFailures < SYNC_FAILURES_TO_PAUSE));

/** Unless one is live for it. */
export async function startMailboxSync(dbx: DbOrTx, mailboxId: string, now: Date = new Date()): Promise<void> {
  const [live] = await dbx
    .select({ id: jobOutbox.id })
    .from(jobOutbox)
    .where(and(eq(jobOutbox.kind, KIND), inArray(jobOutbox.status, ["pending", "failed", "running"]), sql`${jobOutbox.payload}->>'mailbox_id' = ${mailboxId}`))
    .limit(1);
  if (live) return;
  await enqueueJob(dbx, KIND, { mailbox_id: mailboxId }, { runAt: now, idempotencyKey: `${KIND}:${mailboxId}:start:${now.toISOString().slice(0, 19)}` });
}

export async function startMailboxSyncs(db: Db, now: Date = new Date()): Promise<void> {
  const rows = await db.select({ id: outreachMailboxes.id, state: outreachMailboxes.state, pausedReason: outreachMailboxes.pausedReason, removedAt: outreachMailboxes.removedAt, syncFailures: outreachMailboxes.syncFailures }).from(outreachMailboxes).where(isNull(outreachMailboxes.removedAt));
  for (const m of rows) if (readable(m)) await startMailboxSync(db, m.id, now);
}

/** A human message that matched nothing is `unmatched`, so nobody's answer is lost. */
const storedKind = (c: OutreachClassified, matched: boolean): OutreachMessageKind => (c.kind === "reply" && !matched ? "unmatched" : c.kind);
/** What waits for a person in the Inbox. */
const WAITS: ReadonlySet<OutreachMessageKind> = new Set(["reply", "stop_request", "unmatched"]);

async function hardBouncesOfLast(tx: DbOrTx, mailboxId: string, ofLast: number): Promise<number> {
  const [row] = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM (
      SELECT s.id FROM enrolment_steps s JOIN enrolments e ON e.id = s.enrolment_id
      WHERE e.mailbox_id = ${mailboxId} AND s.kind = 'email' AND s.state = 'sent'
      ORDER BY s.done_at DESC NULLS LAST, s.created_at DESC LIMIT ${ofLast}
    ) last JOIN outreach_messages m ON m.step_row_id = last.id AND m.kind = 'bounce_hard' AND m.direction = 'in'`);
  return Number(row?.n ?? 0);
}

async function takeMessage(db: Db, mailbox: { id: string; address: string; ownerId: string }, m: ReadMessage, c: OutreachClassified, opts: { bouncePause: { of_last: number; hard: number; per_day: number }; now: Date; handler: OutreachMessageHandler }): Promise<boolean> {
  // Mail the mailbox sent itself (a copy filed in the inbox) is not something that came back.
  if (c.from === mailbox.address && c.kind === "reply") return false;
  return db.transaction(async (tx) => {
    const found = await matchMessage(tx, mailbox.id, { refs: c.refs, providerThread: m.threadId?.replace(/\u0000/g, "") ?? null, address: c.kind.startsWith("bounce") || c.kind === "blocked" ? c.recipient : c.from });
    // Junk and Spam are read only for reports and replies to this mailbox's own mail. The rest is skipped, never stored
    // nor put before anyone.
    if (m.junk && !((found?.how === "reference" || found?.how === "thread") && found.mailboxId === mailbox.id)) return false;
    // Anyone can write a delivery report by hand: one pauses, counts, moves the ramp or stops anyone only when the
    // headers it returns name a message this mailbox sent.
    const noted = c.report && !(found?.how === "reference" && found.mailboxId === mailbox.id);
    // It still has no effect, but when its recipient is an address this mailbox has an enrolment for it may be real: it
    // waits in the Inbox.
    const unreturned = noted && c.kind === "bounce_hard" && c.refs.length === 0 && c.recipient !== null && found?.how === "address" && found.mailboxId === mailbox.id;
    const match = noted ? null : found;
    const kind = unreturned ? "unmatched" : storedKind(c, match !== null);
    const waits = (WAITS.has(kind) && !noted) || unreturned;
    // Anyone can write any From address too: a message that answers nothing this mailbox sent is trusted only when its
    // provider shows the sender authenticated. Otherwise it is marked as not verified, waits for a person, and does less
    // on its own (`./apply.ts`).
    const unverified = !c.report && !c.authenticated && match?.how !== "reference" && match?.how !== "thread";
    const [row] = await tx
      .insert(outreachMessages)
      .values({
        id: newId("oms"),
        mailboxId: mailbox.id,
        enrolmentId: match?.enrolmentId ?? null,
        contactId: match?.contactId ?? null,
        stepRowId: match?.stepRowId ?? null,
        direction: "in",
        channel: "email",
        messageId: c.messageId,
        inReplyTo: c.inReplyTo,
        providerId: m.providerId.replace(/\u0000/g, ""),
        providerThread: m.threadId?.replace(/\u0000/g, "") ?? null,
        fromAddress: c.from,
        toAddress: c.to,
        subject: c.subject.slice(0, 500),
        text: ((unreturned ? `${SYNC_WORDS.unreturnedBounce(c.recipient!)}\n\n` : "") + (c.ownText || "")).slice(0, 20_000),
        kind,
        assignedTo: waits ? mailbox.ownerId : null,
        status: waits ? "open" : "done",
        unverified,
        at: opts.now,
      })
      .onConflictDoNothing({ target: [outreachMessages.mailboxId, outreachMessages.providerId], where: sql`direction = 'in'` })
      .returning();
    if (!row || noted) return Boolean(row);

    if (kind === "blocked") {
      await countOnDay(tx, mailbox.id, "blocked", opts.now);
      await pauseMailboxesFor(tx, { mailboxId: mailbox.id }, "blocked", opts.now);
    } else if (kind === "bounce_hard") {
      await countOnDay(tx, mailbox.id, "bounced", opts.now);
      const [day] = await tx.select({ bounced: outreachMailboxDays.bounced }).from(outreachMailboxDays).where(and(eq(outreachMailboxDays.mailboxId, mailbox.id), eq(outreachMailboxDays.day, utcDay(opts.now))));
      if ((day?.bounced ?? 0) >= opts.bouncePause.per_day || (await hardBouncesOfLast(tx, mailbox.id, opts.bouncePause.of_last)) >= opts.bouncePause.hard) {
        await pauseMailboxesFor(tx, { mailboxId: mailbox.id }, "bounces", opts.now);
      }
    } else if (kind === "reply" || kind === "stop_request") {
      if (match && !unverified) await countOnDay(tx, mailbox.id, "replied", opts.now);
    }
    await opts.handler.apply(tx, {
      row: row as OutreachMessageRow,
      enrolment: match ? { id: match.enrolmentId, sequenceId: match.sequenceId, contactId: match.contactId } : null,
      returnsOn: c.returnsOn,
    });
    return true;
  });
}

/**
 * Kept bare for a person, so the read moves past it. Matched to nobody, with no effect. False when even that could
 * not be written.
 */
async function keepUntaken(db: Db, mailbox: { id: string; ownerId: string }, m: ReadMessage, now: Date, c: OutreachClassified | null): Promise<boolean> {
  const providerId = m.providerId.replace(/\u0000/g, "").slice(0, 998);
  const seen = c ? { fromAddress: c.from, toAddress: c.to, subject: c.subject.slice(0, 500), kind: WAITS.has(storedKind(c, false)) ? storedKind(c, false) : ("unmatched" as const), unverified: !c.report && !c.authenticated } : { kind: "unmatched" as const };
  try {
    await db
      .insert(outreachMessages)
      .values({ id: newId("oms"), mailboxId: mailbox.id, direction: "in", channel: "email", providerId, text: SYNC_WORDS.notTaken(providerId), ...seen, assignedTo: mailbox.ownerId, status: "open", at: now })
      .onConflictDoNothing({ target: [outreachMessages.mailboxId, outreachMessages.providerId], where: sql`direction = 'in'` });
    return true;
  } catch {
    return false;
  }
}

/** A mailbox paused already keeps its reason (a block stays a block, resumed by a manager only, never by a reconnect). */
async function readFailed(db: Db, mb: typeof outreachMailboxes.$inferSelect, words: string, now: Date): Promise<void> {
  const mailboxId = mb.id;
  await db.transaction(async (tx) => {
    const [after] = await tx
      .update(outreachMailboxes)
      .set({ syncFailures: sql`${outreachMailboxes.syncFailures} + 1`, syncError: words })
      .where(eq(outreachMailboxes.id, mailboxId))
      .returning({ failures: outreachMailboxes.syncFailures });
    const failures = after?.failures ?? 0;
    if (failures >= SYNC_FAILURES_TO_PAUSE) {
      if ((await pauseMailboxesFor(tx, { mailboxId }, "connection", now)) === 0 && mb.state === "paused" && failures === SYNC_FAILURES_TO_PAUSE) {
        await tellAboutMailbox(tx, mb, SYNC_WORDS.cannotRead(mb.address), words);
      }
    }
  });
}

export interface SyncOutcome {
  read: number;
  stored: number;
  renumbered: boolean;
  failed: string | null;
}

export async function syncMailbox(db: Db, mailboxId: string, now: Date = new Date(), handler: OutreachMessageHandler = OUTREACH_MESSAGE_HANDLER): Promise<SyncOutcome> {
  const [mb] = await db.select().from(outreachMailboxes).where(eq(outreachMailboxes.id, mailboxId)).limit(1);
  if (!mb || !readable(mb)) return { read: 0, stored: 0, renumbered: false, failed: null };
  const provider = mailboxProvider(mb);
  if (!provider) return { read: 0, stored: 0, renumbered: false, failed: null };
  // The person it sends for can no longer use Growth: nothing more goes out in their name. Its replies are still read.
  if (mb.state === "active" && !(await decideAccess(mb.ownerId)).allow) {
    await db.transaction((tx) => pauseMailboxesFor(tx, { mailboxId }, "owner_left", now));
  }

  const failedWith = (err: unknown) => (err instanceof OutreachMailError ? err.message : err instanceof Error ? err.message : String(err)).replace(/\u0000/g, "").slice(0, 300);
  let result;
  try {
    result = await provider.readSince(mb.syncCursor ?? null);
  } catch (err) {
    const words = failedWith(err);
    await readFailed(db, mb, words, now);
    return { read: 0, stored: 0, renumbered: false, failed: words };
  }

  const settings = await getOutreachSettings(db);
  // Whose `Authentication-Results` count: on another mail service only its own server's.
  const imapHost = mb.provider === "smtp" && mb.secretBox ? openOutreachSecret(mb.id, mb.secretBox)?.imap_host : undefined;
  const trust = { provider: mb.provider, servers: [imapHost, mb.address.slice(mb.address.lastIndexOf("@") + 1)].filter((s): s is string => !!s) };
  let stored = 0;
  try {
    for (const m of result.messages) {
      // One message at a time: its source is fetched only now, and let go before the next.
      let raw: string | null;
      try {
        raw = await m.load();
      } catch (err) {
        // The provider could not hand it over: the cursor is left where it was.
        const words = failedWith(err);
        await readFailed(db, mb, words, now);
        return { read: result.messages.length, stored, renumbered: false, failed: words };
      }
      // Gone before it was loaded: nothing to take, and the read goes on.
      if (raw === null) continue;
      // Each message in its own guard: one that cannot be taken is kept bare and the read moves past it, so every reply,
      // stop and bounce after it is still read. A take that fails is tried once more first, so a passing deadlock does not
      // turn a real stop into a bare row.
      let c: OutreachClassified | null = null;
      try {
        c = await classifyOutreachMessage(raw, { stopWords: settings.stopWords, now, ...trust });
        const classified = c;
        const take = () => takeMessage(db, mb, m, classified, { bouncePause: settings.bouncePause, now, handler });
        if (await take().catch(take)) stored++;
      } catch (err) {
        if (await keepUntaken(db, mb, m, now, c)) continue;
        // Not even that could be written: the cursor stays, and the mailbox counts a failed read.
        const words = failedWith(err);
        await readFailed(db, mb, words, now);
        return { read: result.messages.length, stored, renumbered: false, failed: words };
      }
    }
  } finally {
    await result.done?.();
  }
  await db.transaction(async (tx) => {
    await tx.update(outreachMailboxes).set({ syncCursor: result.cursor, syncedAt: now, syncFailures: 0, syncError: null }).where(eq(outreachMailboxes.id, mailboxId));
    if (result.renumbered) {
      await writeAudit(tx, { actor: { type: "system" }, action: "outreach.mailbox_read_from_end", targetType: "outreach_mailbox", targetId: mailboxId });
    }
  });
  return { read: result.messages.length, stored, renumbered: result.renumbered, failed: null };
}

/** The next run is queued first, then the read. */
export async function runMailboxSync(db: Db, payload: Record<string, unknown>, job: { id: string }, now: Date = new Date()): Promise<SyncOutcome | null> {
  const mailboxId = typeof payload.mailbox_id === "string" ? payload.mailbox_id : null;
  if (!mailboxId) return null;
  const [mb] = await db.select({ state: outreachMailboxes.state, pausedReason: outreachMailboxes.pausedReason, removedAt: outreachMailboxes.removedAt, syncFailures: outreachMailboxes.syncFailures }).from(outreachMailboxes).where(eq(outreachMailboxes.id, mailboxId)).limit(1);
  // A mailbox no longer read ends its chain; resuming it starts another.
  if (!mb || !readable(mb)) return null;
  await enqueueJob(db, KIND, { mailbox_id: mailboxId }, { runAt: new Date(now.getTime() + SYNC_EVERY_MS), idempotencyKey: `${KIND}:${mailboxId}:after:${job.id}` });
  return syncMailbox(db, mailboxId, now);
}

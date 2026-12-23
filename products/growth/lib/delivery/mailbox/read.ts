import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { ProviderReport } from "@codefox/shared/email/provider-reports.ts";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { bounceMailboxes, jobOutbox, type BounceMailbox } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import { applyReport } from "@/lib/mail/reports";
import { openMailboxPassword } from "../box";
import { serviceUseRefusal } from "../services";
import { DmarcRefused, readDmarcMessage } from "../dmarc/parse";
import { storeDmarcReport } from "../dmarc/store";
import { classifyMailboxMessage, type MailboxItem } from "./classify";
import { failureWords, getMailbox, MAILBOX_REFUSE, markMailbox, portFor } from "./mailbox";
import { dbLookup, matchItem } from "./match";

/**
 * Exactly once: each report is kept by its own id (`mailbox:<mailbox>:<UIDVALIDITY>:<UID>:<n>`), so a run cut off
 * before its cursor moved changes nothing when it reads again, and one run reads at a time (`lease_until`). A changed
 * UIDVALIDITY means the server renumbered the folder: reading starts again from its end, rather than read old
 * messages as new. Anything that is not a report is left where it is.
 */
export const READ_LIMIT = 500;
const LEASE_MS = 5 * 60_000;

export interface MailboxRead {
  read: number;
  reports: number;
  matched: number;
  /** Kept, already kept, or about a domain this workspace does not send from. */
  dmarc: number;
  dmarcRefused: number;
  words: string;
}

export type MailboxReadAnswer = MailboxRead | { skipped: "none" | "busy" | "failing"; words: string };

const plural = (n: number, one: string, many: string) => `${n === 1 ? "1" : n} ${n === 1 ? one : many}`;

export function itemReport(item: MailboxItem, deliveryId: string, ref: string | null, at: Date): ProviderReport {
  const base = { provider: "mailbox" as const, deliveryId, messageId: ref, tags: {}, to: item.recipient ? [item.recipient] : [], at };
  if (item.kind === "complaint") return { ...base, type: "complained" };
  if (item.kind === "delayed") return { ...base, type: "delivery_delayed" };
  return { ...base, type: "bounced", bounce: item.kind, detail: item.detail, code: item.status };
}

async function claim(db: Db, id: string, now: Date): Promise<BounceMailbox | null> {
  const [row] = await db
    .update(bounceMailboxes)
    .set({ leaseUntil: new Date(now.getTime() + LEASE_MS) })
    .where(and(eq(bounceMailboxes.id, id), isNull(bounceMailboxes.removedAt), or(isNull(bounceMailboxes.leaseUntil), lt(bounceMailboxes.leaseUntil, now))))
    .returning();
  return row ?? null;
}

export async function readMailbox(db: Db, now: Date = new Date()): Promise<MailboxReadAnswer> {
  const live = await getMailbox(db);
  if (!live) return { skipped: "none", words: MAILBOX_REFUSE.none };
  const row = await claim(db, live.id, now);
  if (!row) return { skipped: "busy", words: "The bounce mailbox is being read already." };
  try {
    const password = openMailboxPassword(row.id, row.secretBox);
    if (!password) {
      const words = "Its password can no longer be read on this server: enter it again.";
      await markMailbox(db, row, "unreadable", words, now);
      return { skipped: "failing", words };
    }
    const conn = { host: row.host, port: row.port, security: row.security, username: row.username, password };
    let session;
    try {
      session = await portFor(row).connect(conn);
    } catch (err) {
      const words = failureWords(row.host, err);
      await markMailbox(db, row, "failing", words, now);
      return { skipped: "failing", words };
    }
    try {
      let folder;
      try {
        folder = await session.open(row.folder);
      } catch (err) {
        const words = failureWords(row.host, err);
        await markMailbox(db, row, "failing", words, now);
        return { skipped: "failing", words };
      }

      if (row.uidValidity !== null && row.uidValidity !== folder.uidValidity) {
        const words = `${row.host} renumbered ${row.folder}, so reading starts again from its end: what was there already was not read.`;
        await db.update(bounceMailboxes).set({ uidValidity: folder.uidValidity, lastUid: Math.max(0, folder.uidNext - 1), readAt: now }).where(eq(bounceMailboxes.id, row.id));
        await markMailbox(db, row, "reading", words, now);
        return { read: 0, reports: 0, matched: 0, dmarc: 0, dmarcRefused: 0, words };
      }

      let messages;
      try {
        messages = await session.fetchAfter(row.lastUid, READ_LIMIT);
      } catch (err) {
        const words = failureWords(row.host, err);
        await markMailbox(db, row, "failing", words, now);
        return { skipped: "failing", words };
      }

      const lookup = dbLookup(db);
      const settle: number[] = [];
      let reports = 0;
      let matched = 0;
      let dmarc = 0;
      let dmarcRefused = 0;
      let renewed = Date.now();
      for (const m of messages) {
        // A long read keeps its lease, so the next run never reads beside it.
        if (Date.now() - renewed > LEASE_MS / 3) {
          await db.update(bounceMailboxes).set({ leaseUntil: new Date(Date.now() + LEASE_MS) }).where(eq(bounceMailboxes.id, row.id));
          renewed = Date.now();
        }
        const asDmarc = await dmarcBranch(db, m.source, row.id, now);
        if (asDmarc === "read") {
          dmarc += 1;
          settle.push(m.uid);
          continue;
        }
        if (asDmarc === "failed") continue;
        let classified;
        try {
          classified = await classifyMailboxMessage(m.source);
        } catch {
          classified = null;
        }
        if (!classified?.report) {
          // A refused DMARC report is settled like a report; anything else that is no report stays where it is.
          if (asDmarc === "refused") {
            dmarcRefused += 1;
            settle.push(m.uid);
          }
          continue;
        }
        // A bounce wins over a refused file it carries, and is never lost with it.
        reports += 1;
        settle.push(m.uid);
        for (const [n, item] of classified.items.entries()) {
          const found = await matchItem(item, lookup);
          if (found.matched === "message") matched += 1;
          await applyReport(db, itemReport(item, `mailbox:${row.id}:${folder.uidValidity}:${m.uid}:${n}`, found.raw, now), {
            mailboxId: row.id,
            matched: found.matched === "message" ? null : found.matched,
          });
        }
      }

      const last = messages.reduce((top, m) => Math.max(top, m.uid), row.lastUid);
      await db.update(bounceMailboxes).set({ uidValidity: folder.uidValidity, lastUid: last, readAt: now }).where(and(eq(bounceMailboxes.id, row.id), sql`${bounceMailboxes.lastUid} <= ${last}`));
      let words = messages.length ? `Read ${plural(messages.length, "message", "messages")}: ${plural(reports, "report", "reports")}, ${matched} matched to the message that bounced.` : "Nothing new to read.";
      if (dmarc) words += ` ${plural(dmarc, "DMARC report", "DMARC reports")} read.`;
      if (dmarcRefused) words += ` ${plural(dmarcRefused, "DMARC report was", "DMARC reports were")} refused: too large, or not proper XML.`;
      try {
        await session.settle(settle, { afterRead: row.afterRead, moveTo: row.moveTo });
      } catch (err) {
        words += ` The reports could not be ${row.afterRead === "move" ? `moved to ${row.moveTo}` : row.afterRead === "delete" ? "deleted" : "marked as read"}: ${failureWords(row.host, err)}`;
      }
      await markMailbox(db, row, "reading", words, now);
      return { read: messages.length, reports, matched, dmarc, dmarcRefused, words };
    } finally {
      await session.close().catch(() => {});
    }
  } finally {
    await db.update(bounceMailboxes).set({ leaseUntil: null }).where(eq(bounceMailboxes.id, row.id));
  }
}

/**
 * "read" (kept, seen before, or not about a domain this workspace sends from), "refused" when it could not be read
 * safely, "failed" when it could not be kept, "none" when it is not one.
 */
async function dmarcBranch(db: Db, source: Uint8Array | string, mailboxId: string, now: Date): Promise<"read" | "refused" | "failed" | "none"> {
  let report;
  try {
    report = await readDmarcMessage(source);
  } catch (err) {
    if (err instanceof DmarcRefused && (err.reason === "too_large" || err.reason === "doctype" || err.reason === "broken")) return "refused";
    return "none";
  }
  if (!report) return "none";
  try {
    await storeDmarcReport(db, report, { mailboxId, now });
  } catch {
    // The database said no: left unsettled, and one bad report never fails the run.
    return "failed";
  }
  return "read";
}

export async function queueMailboxRead(db: Db, by: User, now: Date = new Date()): Promise<Refused | { queued: true }> {
  const refused = serviceUseRefusal(by);
  if (refused) return { error: refused };
  if (!(await getMailbox(db))) return { error: MAILBOX_REFUSE.none };
  await enqueueJob(db, "delivery.mailbox_read", { once: true }, { idempotencyKey: `delivery.mailbox_read:now:${now.toISOString().slice(0, 16)}` });
  return { queued: true };
}

export async function mailboxChainLive(db: Db): Promise<boolean> {
  const [live] = await db
    .select({ id: jobOutbox.id })
    .from(jobOutbox)
    .where(and(eq(jobOutbox.kind, "delivery.mailbox_read"), sql`${jobOutbox.status} IN ('pending', 'failed', 'running')`, sql`${jobOutbox.payload}->>'once' IS NULL`))
    .limit(1);
  return Boolean(live);
}

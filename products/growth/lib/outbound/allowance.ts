import { and, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { instanceSettings, outreachMailboxDays, outreachMailboxes } from "@/lib/db/schema";
import { capFor, utcDay, type RampMailbox, type RampSettings } from "./ramp";

/**
 * Every send takes one from its mailbox's UTC day in the send's own transaction, by one conditional update (`sent <
 * cap`) that the table's CHECK holds too, so no mailbox passes its cap however many workers send at once. A member's
 * replies to someone who wrote back are counted apart and never refused.
 */

export async function rampSettings(dbx: DbOrTx): Promise<RampSettings> {
  const [row] = await dbx
    .select({ start: instanceSettings.outreachRampStart, step: instanceSettings.outreachRampStep, ceiling: instanceSettings.outreachCeiling })
    .from(instanceSettings)
    .where(eq(instanceSettings.id, "default"))
    .limit(1);
  return row ?? { start: 10, step: 5, ceiling: 40 };
}

async function rampOf(dbx: DbOrTx, mailboxId: string): Promise<RampMailbox | null> {
  const [row] = await dbx
    .select({ ceiling: outreachMailboxes.ceiling, startedOn: outreachMailboxes.rampStartedOn, weeksBack: outreachMailboxes.rampWeeksBack })
    .from(outreachMailboxes)
    .where(eq(outreachMailboxes.id, mailboxId))
    .limit(1);
  return row ?? null;
}

export interface MailboxDay {
  day: string;
  cap: number;
  sent: number;
  conversation: number;
  bounced: number;
  blocked: number;
  replied: number;
  /** Never below zero. */
  left: number;
}

const asDay = (row: typeof outreachMailboxDays.$inferSelect): MailboxDay => ({
  day: row.day,
  cap: row.cap,
  sent: row.sent,
  conversation: row.conversation,
  bounced: row.bounced,
  blocked: row.blocked,
  replied: row.replied,
  left: Math.max(0, row.cap - row.sent),
});

/** Never below what each has sent. `which` names one mailbox, or every mailbox that takes the workspace's ceiling. */
export async function lowerToday(dbx: DbOrTx, which: { mailboxId: string } | "workspace", ceiling: number, now: Date = new Date()): Promise<void> {
  const whose = which === "workspace" ? sql`mailbox_id IN (SELECT id FROM outreach_mailboxes WHERE ceiling IS NULL)` : sql`mailbox_id = ${which.mailboxId}`;
  await dbx.execute(sql`UPDATE outreach_mailbox_days SET cap = LEAST(cap, GREATEST(sent, ${ceiling})) WHERE day = ${utcDay(now)} AND ${whose} AND cap > ${ceiling}`);
}

/** A made row's cap moves only down, when a ceiling is lowered (`lowerToday`). */
export async function makeDay(dbx: DbOrTx, mailboxId: string, day: string): Promise<void> {
  const mailbox = await rampOf(dbx, mailboxId);
  if (!mailbox) return;
  const cap = capFor(await rampSettings(dbx), mailbox, day);
  await dbx.insert(outreachMailboxDays).values({ mailboxId, day, cap }).onConflictDoNothing();
}

/** Read only: a day not made yet answers the cap the ramp gives now and nothing sent. */
export async function peekDay(dbx: DbOrTx, mailboxId: string, now: Date = new Date()): Promise<MailboxDay> {
  const day = utcDay(now);
  const [row] = await dbx
    .select()
    .from(outreachMailboxDays)
    .where(and(eq(outreachMailboxDays.mailboxId, mailboxId), eq(outreachMailboxDays.day, day)))
    .limit(1);
  if (row) return asDay(row);
  const mailbox = await rampOf(dbx, mailboxId);
  const cap = mailbox ? capFor(await rampSettings(dbx), mailbox, day) : 0;
  return { day, cap, sent: 0, conversation: 0, bounced: 0, blocked: 0, replied: 0, left: cap };
}

/** In the caller's transaction: false when the day is used up. The mailbox's first send starts its ramp. */
export async function takeSend(tx: DbOrTx, mailboxId: string, now: Date = new Date()): Promise<boolean> {
  const day = utcDay(now);
  await makeDay(tx, mailboxId, day);
  const taken = await tx
    .update(outreachMailboxDays)
    .set({ sent: sql`${outreachMailboxDays.sent} + 1` })
    .where(and(eq(outreachMailboxDays.mailboxId, mailboxId), eq(outreachMailboxDays.day, day), sql`${outreachMailboxDays.sent} < ${outreachMailboxDays.cap}`))
    .returning({ sent: outreachMailboxDays.sent });
  if (taken.length === 0) return false;
  await tx.update(outreachMailboxes).set({ rampStartedOn: day }).where(and(eq(outreachMailboxes.id, mailboxId), isNull(outreachMailboxes.rampStartedOn)));
  return true;
}

/** A member's reply is outside the cap. */
export async function countOnDay(dbx: DbOrTx, mailboxId: string, what: "conversation" | "bounced" | "blocked" | "replied", now: Date = new Date()): Promise<void> {
  const day = utcDay(now);
  await makeDay(dbx, mailboxId, day);
  const column = outreachMailboxDays[what];
  await dbx
    .update(outreachMailboxDays)
    .set({ [what]: sql`${column} + 1` })
    .where(and(eq(outreachMailboxDays.mailboxId, mailboxId), eq(outreachMailboxDays.day, day)));
}

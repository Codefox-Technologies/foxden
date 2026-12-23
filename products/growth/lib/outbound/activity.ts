import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { writeActivity } from "@/lib/scoring/activity/record";

/**
 * Written in the act's own transaction. A reply's row carries its label once one is set, never its words; an
 * automatic reply, a bounce or a stop request writes none. A click counts once per link of each sent step, a mail
 * scanner's within the first minute not at all.
 */

export async function replyActivity(tx: DbOrTx, m: { messageId: string; contactId: string | null; sequenceId: string; at: Date; label: string | null }): Promise<void> {
  if (!m.contactId) return;
  await writeActivity(tx, [{ contactId: m.contactId, kind: "outreach_reply", at: m.at, live: true, objectId: m.sequenceId, value: m.label, origin: `orp:${m.messageId}`, outreachMessageId: m.messageId }]);
  await (await import("@/lib/scoring/journeys")).wakeWaiting(tx, [m.contactId]);
}

/**
 * The label only, never the reply's words. It is seen again now, so the next scoring pass and trigger scan read it
 * past their cursors; scoring awards once per activity and rule, and a journey enters once per `act:<id>`.
 */
export async function replyLabelled(tx: DbOrTx, messageId: string, label: string | null): Promise<void> {
  const [row] = (await tx.execute(sql`
    UPDATE contact_activity SET value = ${label}, seen_at = now()
    WHERE outreach_message_id = ${messageId} AND kind = 'outreach_reply' AND value IS DISTINCT FROM ${label}
    RETURNING contact_id`)) as unknown as Array<{ contact_id: string }>;
  if (row) await (await import("@/lib/scoring/journeys")).wakeWaiting(tx, [row.contact_id]);
}

/** No query, no fragment. */
export function hostAndPath(url: string): string | null {
  try {
    const u = new URL(url);
    return `${u.host.toLowerCase()}${u.pathname}`;
  } catch {
    return null;
  }
}

export async function clickActivity(tx: DbOrTx, c: { eventId: number; stepRowId: string; index: number; contactId: string | null; sequenceId: string; url: string | null; at: Date }): Promise<void> {
  if (!c.contactId) return;
  const written = await writeActivity(tx, [
    { contactId: c.contactId, kind: "outreach_click", at: c.at, live: true, objectId: c.sequenceId, key: String(c.index), value: c.url ? hostAndPath(c.url) : null, origin: `ocl:${c.stepRowId}:${c.index}`, outreachEventId: c.eventId },
  ]);
  if (written.written) await (await import("@/lib/scoring/journeys")).wakeWaiting(tx, [c.contactId]);
}

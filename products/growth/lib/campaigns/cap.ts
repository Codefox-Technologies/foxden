import { eq, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { CAP_LIMITS } from "./cap-limits";

/**
 * No more than N marketing emails to one person in M days, across campaigns and journeys. What counts: every
 * campaign's and journey's email handed over, or being handed over, by when it was first handed over; an email let
 * past the cap still counts. Test sends and sign-up confirmations never do.
 */

export { CAP_LIMITS };

export interface FrequencyCap {
  emails: number;
  days: number;
}

/** The cap, or null when it is off. */
export async function frequencyCap(dbx: DbOrTx): Promise<FrequencyCap | null> {
  const [row] = await dbx.select({ emails: instanceSettings.capEmails, days: instanceSettings.capDays }).from(instanceSettings).where(eq(instanceSettings.id, "default")).limit(1);
  return row?.emails && row.days ? { emails: row.emails, days: row.days } : null;
}

/** The window is whole 24-hour days, here and in the sums below, whatever the database's zone does to a calendar day. */
const COUNTED = sql`r.allowance_taken AND r.state IN ('sending', 'sent', 'delivered', 'bounced', 'complained')`;
const COUNTED_AT = sql`coalesce(r.first_attempt_at, r.updated_at)`;

/**
 * Read in the caller's transaction: the claim locks the contacts first, so two sends to one person never both read
 * them under it. Contacts under the cap are not in the answer.
 */
export async function atCap(tx: DbOrTx, contactIds: readonly string[], cap: FrequencyCap, now: Date): Promise<Map<string, Date>> {
  if (!contactIds.length) return new Map();
  const rows = (await tx.execute(sql`
    SELECT r.contact_id, count(*)::int AS n, (array_agg(${COUNTED_AT} ORDER BY ${COUNTED_AT} DESC))[${cap.emails}] AS nth
    FROM campaign_recipients r
    WHERE r.contact_id IN ${[...contactIds]} AND ${COUNTED} AND ${COUNTED_AT} > ${now.toISOString()}::timestamptz - (${cap.days} * interval '24 hours')
    GROUP BY r.contact_id
    HAVING count(*) >= ${cap.emails}`)) as unknown as Array<{ contact_id: string; n: number; nth: string }>;
  return new Map(rows.map((r) => [r.contact_id, new Date(new Date(r.nth).getTime() + cap.days * 86_400_000)]));
}

/**
 * In id order, `FOR NO KEY UPDATE`, as `recordConsent` does. A contact another write holds (an erase locks the
 * contact, then its recipient rows: the claim's opposite order) is skipped, never waited on, so the two never
 * deadlock; the rest stay queued for the next batch.
 */
export async function lockForCap(tx: Tx, contactIds: readonly string[]): Promise<Set<string>> {
  if (!contactIds.length) return new Set();
  const rows = (await tx.execute(sql`SELECT id FROM contacts WHERE id IN ${[...contactIds]} ORDER BY id FOR NO KEY UPDATE SKIP LOCKED`)) as unknown as Array<{ id: string }>;
  return new Set(rows.map((r) => r.id));
}

export async function capHolds(dbx: DbOrTx, ids: ReturnType<typeof sql>, cap: FrequencyCap, at: Date): Promise<{ held: number; clearAt: Date | null }> {
  const [row] = (await dbx.execute(sql`
    SELECT count(*)::int AS held, ceil(extract(epoch FROM max(x.nth) + (${cap.days} * interval '24 hours')) / 60)::float8 AS clear_minute FROM (
      SELECT (array_agg(${COUNTED_AT} ORDER BY ${COUNTED_AT} DESC))[${cap.emails}] AS nth
      FROM campaign_recipients r
      WHERE r.contact_id IN (${ids}) AND ${COUNTED} AND ${COUNTED_AT} > ${at.toISOString()}::timestamptz - (${cap.days} * interval '24 hours')
      GROUP BY r.contact_id HAVING count(*) >= ${cap.emails}) x`)) as unknown as Array<{ held: number; clear_minute: number | null }>;
  return { held: row?.held ?? 0, clearAt: row?.clear_minute == null ? null : new Date(row.clear_minute * 60_000) };
}

/** It will count towards the cap too. */
export async function mailOnItsWay(dbx: DbOrTx, ids: ReturnType<typeof sql>, campaignId: string, now: Date): Promise<boolean> {
  const at = now.toISOString();
  const rows = (await dbx.execute(sql`
    SELECT 1 FROM campaign_recipients r JOIN campaigns k ON k.id = r.campaign_id AND k.state = 'sending'
    WHERE r.campaign_id <> ${campaignId} AND r.state = 'queued' AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= ${at}) AND (r.send_at IS NULL OR r.send_at <= ${at})
      AND r.contact_id IN (${ids}) LIMIT 1`)) as unknown as unknown[];
  return rows.length > 0;
}

export async function heldBack(dbx: DbOrTx, now: Date = new Date()): Promise<{ emails: number; people: number }> {
  const [row] = (await dbx.execute(sql`
    SELECT count(*)::int AS emails, count(DISTINCT contact_id)::int AS people FROM campaign_recipients
    WHERE capped_at > ${now.toISOString()}::timestamptz - interval '30 days'`)) as unknown as Array<{ emails: number; people: number }>;
  return { emails: row?.emails ?? 0, people: row?.people ?? 0 };
}

export const CAP_REFUSE = `Only a person who can manage ${HEAD.name} can change how often one person hears from you.`;
export const CAP_LOOSER_BY_TOOL =
  "While what assistants ask waits for a person, a tool cannot turn the frequency cap off or let more emails through it: a person chooses it on Settings, Sending.";

const wasWords = (c: FrequencyCap | null): string => (c ? `${c.emails === 1 ? "1 email" : `${c.emails} emails`} in ${c.days === 1 ? "1 day" : `${c.days} days`}` : "off");

/**
 * A manager's, never an agent's. While the hold is on, a tool may turn it on or tighten it, but not turn it off,
 * raise its emails or shorten its days: what lets more mail reach a person is a person's.
 */
export async function setFrequencyCap(db: Db, by: User, input: { emails?: unknown; days?: unknown; off?: unknown }, via: Via = "screen"): Promise<Refused | { cap: FrequencyCap | null; changed: boolean }> {
  if (by.kind === "agent" || !canManage(by)) return { error: CAP_REFUSE };
  let next: FrequencyCap | null;
  if (input.off === true || input.off === "true") next = null;
  else {
    const emails = Number(input.emails);
    const days = Number(input.days);
    if (!Number.isInteger(emails) || emails < CAP_LIMITS.emails.min || emails > CAP_LIMITS.emails.max) return { error: `Say how many emails, a whole number from ${CAP_LIMITS.emails.min} to ${CAP_LIMITS.emails.max}.` };
    if (!(CAP_LIMITS.days as readonly number[]).includes(days)) return { error: `Say how many days: ${CAP_LIMITS.days.slice(0, -1).join(", ")} or ${CAP_LIMITS.days.at(-1)}.` };
    next = { emails, days };
  }
  return db.transaction(async (tx) => {
    const was = await frequencyCap(tx);
    if ((was === null && next === null) || (was && next && was.emails === next.emails && was.days === next.days)) return { cap: was, changed: false };
    const looser = was !== null && (next === null || next.emails > was.emails || next.days < was.days);
    if (looser && (await mustAsk(tx, by, via))) return { error: CAP_LOOSER_BY_TOOL };
    await tx.update(instanceSettings).set({ capEmails: next?.emails ?? null, capDays: next?.days ?? null, updatedAt: new Date() }).where(eq(instanceSettings.id, "default"));
    await writeAudit(tx, {
      actor: { type: "user", id: by.id },
      action: "mail.frequency_cap_changed",
      targetType: "settings",
      meta: next ? { emails: next.emails, days: next.days, was: wasWords(was) } : { off: true, was: wasWords(was) },
    });
    return { cap: next, changed: true };
  });
}

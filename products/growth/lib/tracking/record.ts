import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import type { EventClient } from "@/lib/db/schema";
import { deliveredTo } from "@/lib/delivery/reports/log";
import { linkClicked } from "@/lib/outgoing-events/email";

/**
 * Recording what a reader did: the event row, the recipient's row and the link's totals in one transaction that holds
 * the recipient's row, so two clicks at the same moment both count and a person counts once per link. A campaign's
 * results read the recipient and link rows, never the events, so the daily sweep and an erase change no total.
 * A click within `AUTOMATIC_WITHIN_MS` of the message going is likely a mail scanner's: it is recorded and marked
 * `automatic`, and the results show clicks with and without them. Opens are not marked: every open is "opened, at
 * least".
 * A person's open or click proves the message arrived, so it ends the address's run of soft bounces: a mail server
 * with no delivery reports must not let unsigned bounces add up against a reader who opens their mail.
 * A token whose contact was erased records nothing.
 */

export const AUTOMATIC_WITHIN_MS = 60_000;

/** From its user agent only. */
export function clientOf(userAgent: string | null | undefined): EventClient {
  const ua = userAgent ?? "";
  if (/ImageProxy|MailProxy|ggpht\.com/i.test(ua)) return "mail_proxy";
  if (/^Mozilla\/5\.0 .*\b(Chrome|Firefox|Safari|Edg|OPR)\/\d/.test(ua)) return "browser";
  return "other";
}

export type Recorded = "recorded" | "unknown";

/** `unknown`: no such link, no such recipient, or the contact was erased. */
export async function recordClick(db: Db, input: { linkId: string; contactId: string; at?: Date; userAgent?: string | null }): Promise<Recorded> {
  const at = input.at ?? new Date();
  return db.transaction(async (tx) => {
    const [row] = (await tx.execute(sql`
      SELECT r.campaign_id, r.clicked_links, coalesce(r.sent_at, r.first_attempt_at) AS went, c.normalized_email
      FROM campaign_links l
      JOIN campaign_recipients r ON r.campaign_id = l.campaign_id AND r.contact_id = ${input.contactId}
      JOIN contacts c ON c.id = r.contact_id
      WHERE l.id = ${input.linkId} AND l.untracked IS NULL
      FOR UPDATE OF r`)) as unknown as Array<{ campaign_id: string; clicked_links: string[]; went: string | null; normalized_email: string }>;
    if (!row) return "unknown";
    const automatic = row.went !== null && at.getTime() - new Date(row.went).getTime() < AUTOMATIC_WITHIN_MS;
    const first = !row.clicked_links.includes(input.linkId);
    await tx.execute(sql`
      INSERT INTO email_events (campaign_id, contact_id, type, link_id, at, client, automatic)
      VALUES (${row.campaign_id}, ${input.contactId}, 'click', ${input.linkId}, ${at.toISOString()}, ${clientOf(input.userAgent)}, ${automatic})`);
    await tx.execute(sql`
      UPDATE campaign_recipients SET
        clicks = clicks + 1,
        auto_clicks = auto_clicks + ${automatic ? 1 : 0},
        first_clicked_at = least(coalesce(first_clicked_at, ${at.toISOString()}::timestamptz), ${at.toISOString()}::timestamptz),
        last_clicked_at = greatest(coalesce(last_clicked_at, ${at.toISOString()}::timestamptz), ${at.toISOString()}::timestamptz),
        clicked_links = ${first ? sql`array_append(clicked_links, ${input.linkId}::text)` : sql`clicked_links`}
      WHERE campaign_id = ${row.campaign_id} AND contact_id = ${input.contactId}`);
    await tx.execute(sql`UPDATE campaign_links SET clicks = clicks + 1, people = people + ${first ? 1 : 0} WHERE id = ${input.linkId}`);
    // Proof the message arrived: it ends the address's run of soft bounces (a scanner's does not).
    if (!automatic) await deliveredTo(tx, row.normalized_email, at);
    // A person's click, never a likely scanner's.
    if (!automatic) await linkClicked(tx, { campaignId: row.campaign_id, contactId: input.contactId, linkId: input.linkId, at });
    return "recorded";
  });
}

/** `unknown`: no such recipient, or the contact was erased. */
export async function recordOpen(db: Db, input: { campaignId: string; contactId: string; at?: Date; userAgent?: string | null }): Promise<Recorded> {
  const at = input.at ?? new Date();
  return db.transaction(async (tx) => {
    const done = (await tx.execute(sql`
      UPDATE campaign_recipients r SET
        opens = r.opens + 1,
        first_opened_at = least(coalesce(r.first_opened_at, ${at.toISOString()}::timestamptz), ${at.toISOString()}::timestamptz),
        last_opened_at = greatest(coalesce(r.last_opened_at, ${at.toISOString()}::timestamptz), ${at.toISOString()}::timestamptz)
      FROM contacts c
      WHERE r.campaign_id = ${input.campaignId} AND r.contact_id = ${input.contactId} AND c.id = r.contact_id
      RETURNING c.normalized_email, coalesce(r.sent_at, r.first_attempt_at) AS went`)) as unknown as Array<{ normalized_email: string; went: string | null }>;
    const [row] = done;
    if (!row) return "unknown";
    // An open a minute or more after the message went is proof it arrived: it ends the address's run of soft bounces,
    // as a provider's delivery report does (a plain relay sends none). One sooner is likely a mail scanner's.
    if (row.went !== null && at.getTime() - new Date(row.went).getTime() >= AUTOMATIC_WITHIN_MS) await deliveredTo(tx, row.normalized_email, at);
    await tx.execute(sql`
      INSERT INTO email_events (campaign_id, contact_id, type, at, client)
      VALUES (${input.campaignId}, ${input.contactId}, 'open', ${at.toISOString()}, ${clientOf(input.userAgent)})`);
    return "recorded";
  });
}

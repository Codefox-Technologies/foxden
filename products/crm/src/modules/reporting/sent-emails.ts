import { sql } from "drizzle-orm";
import { MAIL_SYNC_SOURCES, sqlList } from "@/modules/activities/sources";
import { touchesTestRecord } from "@/modules/test-records/service";

const SYNCED = sqlList(MAIL_SYNC_SOURCES);

/**
 * The activity is read as `a`: sent from Fennec, or synced as outbound, not an auto-reply and not a
 * calendar's invitation mail (Gmail's by its Message-ID, Outlook's by `calendarMail`), which counts as the
 * meeting.
 */
export const outboundEmail = (a: string) => sql.raw(`(${a}.kind = 'email_sent' OR (${a}.kind = 'note' AND ${a}.payload->>'source' IN (${SYNCED})
  AND ${a}.payload->>'direction' = 'outbound' AND ${a}.payload->>'autoReply' IS DISTINCT FROM 'true'
  AND COALESCE(${a}.payload->>'messageIdHeader', '') NOT LIKE '<calendar-%'
  AND ${a}.payload->>'calendarMail' IS DISTINCT FROM 'true'))`);

/** One logged with no direction is from before replies were logged, and was a message sent. */
export const linkedinSent = (a: string) =>
  sql.raw(`(${a}.kind = 'note' AND ${a}.payload->>'channel' = 'linkedin' AND COALESCE(${a}.payload->>'direction', 'sent') = 'sent')`);

/** Whoever sent it from Fennec, or the user whose mailbox a synced one left. */
export const emailSender = (a: string) => sql.raw(`CASE WHEN ${a}.payload->>'source' IN (${SYNCED})
  THEN COALESCE(${a}.payload->>'senderUserId', (SELECT u.id FROM users u WHERE lower(u.email) = lower(${a}.participants->>0) LIMIT 1)) ELSE ${a}.actor_user_id END`);

/**
 * A synced one by its Message-ID header, so copies from several mailboxes are one email. Any other
 * activity is itself.
 */
export const emailKey = (a: string) => sql.raw(`CASE WHEN ${a}.kind = 'email_sent' THEN 'sent:' || COALESCE(${a}.payload->>'emailMessageId', ${a}.id)
  ELSE 'gmail:' || COALESCE(${a}.payload->>'messageIdHeader', ${a}.payload->>'gmailMessageId', ${a}.payload->>'outlookMessageId', ${a}.id) END`);

/** In [from, to), one row per person an email is filed against, so count `DISTINCT id`. */
export function sentEmailsCte(fromIso: string, toIso: string) {
  return sql`      WITH sent AS (
        SELECT DISTINCT
          ${emailKey("a")} AS id,
          ${emailSender("a")} AS sender,
          a.contact_id, a.deal_id, a.occurred_at AS at, a.title
        FROM activities a
        WHERE a.occurred_at >= ${fromIso}::timestamptz AND a.occurred_at < ${toIso}::timestamptz
          AND ${outboundEmail("a")}
          AND NOT ${touchesTestRecord(sql`a.contact_id`, sql`a.deal_id`)}
      )
`;
}

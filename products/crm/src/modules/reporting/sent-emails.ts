import { sql } from "drizzle-orm";
import { MAIL_SYNC_SOURCES, sqlList } from "@/modules/activities/sources";
import { touchesTestRecord } from "@/modules/test-records/service";

const SYNCED = sqlList(MAIL_SYNC_SOURCES);

/**
 * An activity read as `a` that is an email we sent: from Fennec, or synced from
 * Gmail or Outlook as outbound, not an auto-reply, and not a calendar's invitation mail
 * (that is the meeting, which Meetings counts, not an email written): Gmail's by
 * its Message-ID, Outlook's by the `calendarMail` the sync read off the message.
 */
export const outboundEmail = (a: string) => sql.raw(`(${a}.kind = 'email_sent' OR (${a}.kind = 'note' AND ${a}.payload->>'source' IN (${SYNCED})
  AND ${a}.payload->>'direction' = 'outbound' AND ${a}.payload->>'autoReply' IS DISTINCT FROM 'true'
  AND COALESCE(${a}.payload->>'messageIdHeader', '') NOT LIKE '<calendar-%'
  AND ${a}.payload->>'calendarMail' IS DISTINCT FROM 'true'))`);

/** An activity read as `a` that is a LinkedIn message logged as sent (`logOutreach`); one logged before replies were has no direction and was a message sent. */
export const linkedinSent = (a: string) =>
  sql.raw(`(${a}.kind = 'note' AND ${a}.payload->>'channel' = 'linkedin' AND COALESCE(${a}.payload->>'direction', 'sent') = 'sent')`);

/** Who sent an email activity read as `a`: whoever sent it from Fennec, or the user whose mailbox a synced one left. */
export const emailSender = (a: string) => sql.raw(`CASE WHEN ${a}.payload->>'source' IN (${SYNCED})
  THEN COALESCE(${a}.payload->>'senderUserId', (SELECT u.id FROM users u WHERE lower(u.email) = lower(${a}.participants->>0) LIMIT 1)) ELSE ${a}.actor_user_id END`);

/**
 * Which email an activity read as `a` is: one sent from Fennec by its message,
 * one synced from Gmail or Outlook by its Message-ID header, so the copies
 * synced from several mailboxes, on either provider, are one email. Any other activity is itself.
 */
export const emailKey = (a: string) => sql.raw(`CASE WHEN ${a}.kind = 'email_sent' THEN 'sent:' || COALESCE(${a}.payload->>'emailMessageId', ${a}.id)
  ELSE 'gmail:' || COALESCE(${a}.payload->>'messageIdHeader', ${a}.payload->>'gmailMessageId', ${a}.payload->>'outlookMessageId', ${a}.id) END`);

/**
 * `sent`: the emails sent in [from, to), an email once however many times it
 * was synced, with its sender, and one row per person it is filed against
 * (`contact_id`, `deal_id`, `at`, `title`), so count `DISTINCT id`.
 */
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

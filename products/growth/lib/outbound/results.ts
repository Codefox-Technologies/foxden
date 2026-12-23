import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { meetingsBooked, noMeetings, type MeetingsFrom } from "./meetings";

/**
 * Read by the sequence's page, the tool and the results alike. Replied is human replies only (a reply or a stop
 * request, never an automatic answer); a scanner's clicks are counted apart.
 */

export interface StepFigures {
  stepId: string;
  variant: string | null;
  reached: number;
  replied: number;
  interested: number;
  bounced: number;
  /** Null for a step nobody was tracked on. */
  opened: number | null;
  clicked: number | null;
  scannerClicks: number | null;
}

export interface SequenceResults {
  sequenceId: string;
  enrolled: number;
  reached: number;
  replied: number;
  interested: number;
  bounced: number;
  /** Each person's once, wherever booked (`./meetings.ts`). */
  booked: number;
  meetings: MeetingsFrom;
  /** Within 60 days of their first step. */
  deals: number;
  stopped: Record<string, number>;
  /** `timed` is those whose length Cape told (an older Cape tells none); `talkSec` is whole seconds. */
  calls: { made: number; timed: number; talkSec: number };
  steps: StepFigures[];
  mailboxes: Array<{ mailboxId: string; address: string; sent: number; replied: number; bounced: number; blocked: number }>;
  /** Read counts only receipts: a person whose WhatsApp sends none is never counted unread. */
  whatsapp: { sent: number; delivered: number; read: number };
}

const n = (v: unknown) => Number(v ?? 0);
/** An `outreach_messages` row as `m`: a reply or a stop request, never an automatic answer. */
export const HUMAN_REPLY = sql`m.direction = 'in' AND m.kind IN ('reply', 'stop_request')`;
const HUMAN = HUMAN_REPLY;

/** Over the enrolments `where` names (as `e`). One fragment, so the page, the tool and the list agree. */
export const callFiguresSql = (where: SQL) => sql`
      (SELECT count(*) FROM enrolment_steps s JOIN enrolments e ON e.id = s.enrolment_id
        WHERE ${where} AND s.kind = 'call' AND s.state = 'done' AND s.outcome ? 'call') AS calls_made,
      (SELECT count(*) FROM enrolment_steps s JOIN enrolments e ON e.id = s.enrolment_id
        WHERE ${where} AND s.kind = 'call' AND s.state = 'done' AND jsonb_typeof(s.outcome -> 'duration_sec') = 'number') AS calls_timed,
      (SELECT coalesce(sum((s.outcome ->> 'duration_sec')::int), 0) FROM enrolment_steps s JOIN enrolments e ON e.id = s.enrolment_id
        WHERE ${where} AND s.kind = 'call' AND s.state = 'done' AND jsonb_typeof(s.outcome -> 'duration_sec') = 'number') AS talk_sec`;

export async function sequenceResults(dbx: DbOrTx, sequenceId: string): Promise<SequenceResults> {
  const steps = (await dbx.execute(sql`
    SELECT s.step_id, s.variant,
      count(DISTINCT s.enrolment_id) FILTER (WHERE s.kind = 'email' AND s.state = 'sent') AS reached,
      count(DISTINCT m.id) FILTER (WHERE ${HUMAN}) AS replied,
      count(DISTINCT m.id) FILTER (WHERE ${HUMAN} AND m.label = 'interested') AS interested,
      count(DISTINCT m.id) FILTER (WHERE m.direction = 'in' AND m.kind = 'bounce_hard') AS bounced,
      bool_or(s.tracked) AS tracked,
      count(DISTINCT s.id) FILTER (WHERE s.tracked AND s.opened_at IS NOT NULL) AS opened,
      count(DISTINCT s.id) FILTER (WHERE s.tracked AND s.clicked_at IS NOT NULL) AS clicked,
      (SELECT count(*) FROM outreach_events e JOIN enrolment_steps s2 ON s2.id = e.step_row_id JOIN enrolments e2 ON e2.id = s2.enrolment_id
        WHERE e2.sequence_id = ${sequenceId} AND s2.step_id = s.step_id AND s2.variant IS NOT DISTINCT FROM s.variant AND e.kind = 'click' AND e.automatic) AS scanner
    FROM enrolment_steps s
    JOIN enrolments e ON e.id = s.enrolment_id
    LEFT JOIN outreach_messages m ON m.step_row_id = s.id
    WHERE e.sequence_id = ${sequenceId}
    GROUP BY s.step_id, s.variant
    ORDER BY s.step_id, s.variant NULLS FIRST`)) as unknown as Array<Record<string, unknown>>;

  const [whole] = (await dbx.execute(sql`
    SELECT
      (SELECT count(*) FROM enrolments WHERE sequence_id = ${sequenceId}) AS enrolled,
      (SELECT count(DISTINCT s.enrolment_id) FROM enrolment_steps s JOIN enrolments e ON e.id = s.enrolment_id
        WHERE e.sequence_id = ${sequenceId} AND s.kind = 'email' AND s.state = 'sent') AS reached,
      (SELECT count(DISTINCT m.enrolment_id) FROM outreach_messages m JOIN enrolments e ON e.id = m.enrolment_id WHERE e.sequence_id = ${sequenceId} AND ${HUMAN}) AS replied,
      (SELECT count(DISTINCT m.enrolment_id) FROM outreach_messages m JOIN enrolments e ON e.id = m.enrolment_id WHERE e.sequence_id = ${sequenceId} AND ${HUMAN} AND m.label = 'interested') AS interested,
      (SELECT count(DISTINCT m.enrolment_id) FROM outreach_messages m JOIN enrolments e ON e.id = m.enrolment_id WHERE e.sequence_id = ${sequenceId} AND m.direction = 'in' AND m.kind = 'bounce_hard') AS bounced,
      (SELECT count(*) FROM enrolments e
        JOIN contacts c ON c.id = e.contact_id AND c.fennec_contact_id IS NOT NULL
        JOIN LATERAL (SELECT min(s.done_at) AS first FROM enrolment_steps s WHERE s.enrolment_id = e.id) f ON f.first IS NOT NULL
        WHERE e.sequence_id = ${sequenceId} AND EXISTS (
          SELECT 1 FROM fennec_deals d WHERE c.fennec_contact_id = ANY (d.contact_fennec_ids) AND NOT d.is_test AND d.gone_at IS NULL
            AND d.opened_at >= f.first AND d.opened_at < f.first + interval '60 days')) AS deals,
      ${callFiguresSql(sql`e.sequence_id = ${sequenceId}`)}`)) as unknown as Array<Record<string, unknown>>;

  const stopped = (await dbx.execute(sql`SELECT stop_reason, count(*) AS n FROM enrolments WHERE sequence_id = ${sequenceId} AND state = 'stopped' GROUP BY stop_reason ORDER BY stop_reason`)) as unknown as Array<{ stop_reason: string; n: unknown }>;

  const mailboxes = (await dbx.execute(sql`
    SELECT b.id, b.address, coalesce(sum(d.sent), 0) AS sent, coalesce(sum(d.replied), 0) AS replied, coalesce(sum(d.bounced), 0) AS bounced, coalesce(sum(d.blocked), 0) AS blocked
    FROM outreach_mailboxes b LEFT JOIN outreach_mailbox_days d ON d.mailbox_id = b.id
    WHERE b.id IN (SELECT DISTINCT mailbox_id FROM enrolments WHERE sequence_id = ${sequenceId} AND mailbox_id IS NOT NULL)
    GROUP BY b.id, b.address ORDER BY b.address`)) as unknown as Array<Record<string, unknown>>;

  const [whatsapp] = (await dbx.execute(sql`
    SELECT count(*) AS sent, count(*) FILTER (WHERE s.outcome ? 'delivered') AS delivered, count(*) FILTER (WHERE s.outcome ? 'read') AS read
    FROM enrolment_steps s JOIN enrolments e ON e.id = s.enrolment_id
    WHERE e.sequence_id = ${sequenceId} AND s.kind = 'whatsapp' AND s.state = 'sent'`)) as unknown as Array<Record<string, unknown>>;

  const meetings = (await meetingsBooked(dbx, [sequenceId])).get(sequenceId) ?? noMeetings();
  return {
    sequenceId,
    enrolled: n(whole?.enrolled),
    reached: n(whole?.reached),
    replied: n(whole?.replied),
    interested: n(whole?.interested),
    bounced: n(whole?.bounced),
    booked: meetings.total,
    meetings,
    deals: n(whole?.deals),
    calls: { made: n(whole?.calls_made), timed: n(whole?.calls_timed), talkSec: n(whole?.talk_sec) },
    stopped: Object.fromEntries(stopped.map((r) => [r.stop_reason, n(r.n)])),
    steps: steps.map((r) => ({
      stepId: String(r.step_id),
      variant: (r.variant as string | null) ?? null,
      reached: n(r.reached),
      replied: n(r.replied),
      interested: n(r.interested),
      bounced: n(r.bounced),
      opened: r.tracked ? n(r.opened) : null,
      clicked: r.tracked ? n(r.clicked) : null,
      scannerClicks: r.tracked ? n(r.scanner) : null,
    })),
    mailboxes: mailboxes.map((r) => ({ mailboxId: String(r.id), address: String(r.address), sent: n(r.sent), replied: n(r.replied), bounced: n(r.bounced), blocked: n(r.blocked) })),
    whatsapp: { sent: n(whatsapp?.sent), delivered: n(whatsapp?.delivered), read: n(whatsapp?.read) },
  };
}

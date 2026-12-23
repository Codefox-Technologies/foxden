import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { EnrolmentBooking } from "@/lib/db/schema/outbound";

/** Outreach is not a campaign and never counts towards the frequency cap. */
export interface ContactOutreachEmail {
  stepRowId: string;
  sequenceId: string;
  sequence: string;
  mailbox: string | null;
  at: Date;
  state: "sent" | "in_doubt";
  replied: boolean;
}

export async function contactOutreachEmails(dbx: DbOrTx, contactId: string, limit = 50): Promise<ContactOutreachEmail[]> {
  const rows = (await dbx.execute(sql`
    SELECT es.id AS step_row_id, e.sequence_id, s.name AS sequence, m.address AS mailbox, coalesce(es.done_at, es.due_at) AS at, es.state,
      EXISTS (SELECT 1 FROM outreach_messages om WHERE om.enrolment_id = e.id AND om.direction = 'in' AND om.kind = 'reply') AS replied
    FROM enrolment_steps es
    JOIN enrolments e ON e.id = es.enrolment_id
    JOIN sequences s ON s.id = e.sequence_id
    LEFT JOIN outreach_mailboxes m ON m.id = e.mailbox_id
    WHERE e.contact_id = ${contactId} AND es.kind = 'email' AND es.state IN ('sent', 'in_doubt')
    ORDER BY coalesce(es.done_at, es.due_at) DESC, es.id
    LIMIT ${limit}`)) as unknown as Array<{ step_row_id: string; sequence_id: string; sequence: string; mailbox: string | null; at: string | Date; state: "sent" | "in_doubt"; replied: boolean }>;
  return rows.map((r) => ({ stepRowId: r.step_row_id, sequenceId: r.sequence_id, sequence: r.sequence, mailbox: r.mailbox, at: new Date(r.at), state: r.state, replied: r.replied }));
}

export interface LatestCall {
  call: string;
  callId: string;
  durationSec: number | null;
  practice: boolean;
}

export async function sequenceLatestCalls(dbx: DbOrTx, sequenceId: string): Promise<Map<string, LatestCall>> {
  const rows = (await dbx.execute(sql`
    SELECT DISTINCT ON (es.enrolment_id) es.enrolment_id, es.outcome
    FROM enrolment_steps es JOIN enrolments e ON e.id = es.enrolment_id
    WHERE e.sequence_id = ${sequenceId} AND es.kind = 'call' AND es.state = 'done' AND es.outcome ? 'call_id'
    ORDER BY es.enrolment_id, es.done_at DESC, es.id`)) as unknown as Array<{ enrolment_id: string; outcome: Record<string, unknown> }>;
  return new Map(rows.map((r) => [r.enrolment_id, {
    call: String(r.outcome.call),
    callId: String(r.outcome.call_id),
    durationSec: typeof r.outcome.duration_sec === "number" ? r.outcome.duration_sec : null,
    practice: (r.outcome.cape as { practice?: unknown } | undefined)?.practice === true,
  }]));
}

export interface ContactOutreachChannel {
  stepRowId: string;
  sequenceId: string;
  sequence: string;
  kind: "call" | "whatsapp";
  state: string;
  at: Date;
  call: string | null;
  /** In whole seconds, once Cape told it (an older Cape never does). */
  callId: string | null;
  durationSec: number | null;
  enrolmentId: string;
  practice: boolean;
  template: string | null;
  variables: string[];
  delivered: boolean;
  /** Null is never "not read": the person's WhatsApp may not send receipts, and an older Culpeo never says. */
  readAt: Date | null;
  wroteBack: boolean;
  why: string | null;
}

export async function contactOutreachChannels(dbx: DbOrTx, contactId: string, limit = 50): Promise<ContactOutreachChannel[]> {
  const rows = (await dbx.execute(sql`
    SELECT es.id, e.id AS enrolment_id, e.sequence_id, s.name AS sequence, es.kind, es.state, coalesce(es.done_at, es.due_at) AS at, es.outcome, es.skip_reason,
      EXISTS (SELECT 1 FROM outreach_messages om WHERE om.step_row_id = es.id AND om.direction = 'in' AND om.channel = 'whatsapp') AS wrote
    FROM enrolment_steps es
    JOIN enrolments e ON e.id = es.enrolment_id
    JOIN sequences s ON s.id = e.sequence_id
    WHERE e.contact_id = ${contactId} AND es.kind IN ('call', 'whatsapp')
    ORDER BY coalesce(es.done_at, es.due_at) DESC, es.id
    LIMIT ${limit}`)) as unknown as Array<{ id: string; enrolment_id: string; sequence_id: string; sequence: string; kind: "call" | "whatsapp"; state: string; at: string | Date; outcome: Record<string, unknown> | null; skip_reason: string | null; wrote: boolean }>;
  return rows.map((r) => ({
    stepRowId: r.id,
    sequenceId: r.sequence_id,
    sequence: r.sequence,
    kind: r.kind,
    state: r.state,
    at: new Date(r.at),
    call: typeof r.outcome?.call === "string" ? r.outcome.call : null,
    callId: typeof r.outcome?.call_id === "string" ? r.outcome.call_id : null,
    durationSec: typeof r.outcome?.duration_sec === "number" ? r.outcome.duration_sec : null,
    enrolmentId: r.enrolment_id,
    practice: (r.outcome?.cape as { practice?: unknown } | undefined)?.practice === true,
    template: typeof r.outcome?.template === "string" ? r.outcome.template : null,
    variables: Array.isArray(r.outcome?.variables) ? (r.outcome.variables as unknown[]).map(String) : [],
    delivered: typeof r.outcome?.delivered === "string",
    readAt: typeof r.outcome?.read === "string" ? new Date(r.outcome.read) : null,
    wroteBack: r.wrote,
    why: r.skip_reason,
  }));
}

export interface ContactOutreachBooking {
  enrolmentId: string;
  sequenceId: string;
  sequence: string;
  booking: EnrolmentBooking;
}

export async function contactOutreachBookings(dbx: DbOrTx, contactId: string, limit = 20): Promise<ContactOutreachBooking[]> {
  const rows = (await dbx.execute(sql`
    SELECT e.id, e.sequence_id, s.name AS sequence, e.booking
    FROM enrolments e
    JOIN sequences s ON s.id = e.sequence_id
    WHERE e.contact_id = ${contactId} AND e.booking IS NOT NULL
    ORDER BY e.booking ->> 'booked_at' DESC, e.id
    LIMIT ${limit}`)) as unknown as Array<{ id: string; sequence_id: string; sequence: string; booking: EnrolmentBooking }>;
  return rows.map((r) => ({ enrolmentId: r.id, sequenceId: r.sequence_id, sequence: r.sequence, booking: r.booking }));
}

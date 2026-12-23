import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";

/**
 * One count wherever it is shown. A call's meeting and a booking for the same person within a day are one meeting. A
 * booking cancelled in Arctic leaves the count and is said apart; a call's own "meeting booked" still counts by
 * itself.
 */

export interface MeetingsFrom {
  total: number;
  arctic: number;
  recorded: number;
  call: number;
  /** A call's meeting and a booking within a day of it, for one person: one meeting. */
  callAndBooking: number;
  /** Not in `total`. */
  cancelled: number;
}

const ZERO: MeetingsFrom = { total: 0, arctic: 0, recorded: 0, call: 0, callAndBooking: 0, cancelled: 0 };
export const noMeetings = (): MeetingsFrom => ({ ...ZERO });

export const MEETING_CALL_KEY = "meeting_booked";

export async function meetingsBooked(dbx: DbOrTx, sequenceIds: readonly string[]): Promise<Map<string, MeetingsFrom>> {
  const out = new Map<string, MeetingsFrom>();
  if (!sequenceIds.length) return out;
  const rows = (await dbx.execute(sql`
    WITH people AS (
      SELECT e.sequence_id, e.stop_reason = 'booked' AND NOT x.cancelled AS booked, coalesce(e.stopped_via = 'system', false) AS by_arctic,
        cm.at IS NOT NULL AS on_call, e.stop_reason = 'booked' AND x.cancelled AS cancelled,
        (e.stop_reason = 'booked' AND NOT x.cancelled AND cm.at IS NOT NULL AND abs(extract(epoch FROM e.stopped_at - cm.at)) <= 86400) AS one
      FROM enrolments e
      CROSS JOIN LATERAL (SELECT coalesce(e.booking ->> 'state' = 'cancelled', false) AS cancelled) x
      LEFT JOIN LATERAL (
        SELECT min(s.done_at) AS at FROM enrolment_steps s
        WHERE s.enrolment_id = e.id AND s.kind = 'call' AND s.state = 'done' AND s.outcome ->> 'call' = ${MEETING_CALL_KEY}
      ) cm ON true
      WHERE e.sequence_id IN (${sql.join(sequenceIds.map((id) => sql`${id}`), sql`, `)})
        AND (e.stop_reason = 'booked' OR cm.at IS NOT NULL)
    )
    SELECT sequence_id,
      count(*) FILTER (WHERE one)::int AS call_and_booking,
      count(*) FILTER (WHERE booked AND by_arctic AND NOT one)::int AS arctic,
      count(*) FILTER (WHERE booked AND NOT by_arctic AND NOT one)::int AS recorded,
      count(*) FILTER (WHERE on_call AND NOT one)::int AS call,
      count(*) FILTER (WHERE cancelled)::int AS cancelled
    FROM people GROUP BY sequence_id`)) as unknown as Array<{ sequence_id: string; call_and_booking: number; arctic: number; recorded: number; call: number; cancelled: number }>;
  for (const r of rows) {
    const m = { arctic: r.arctic, recorded: r.recorded, call: r.call, callAndBooking: r.call_and_booking };
    out.set(r.sequence_id, { ...m, total: m.arctic + m.recorded + m.call + m.callAndBooking, cancelled: r.cancelled });
  }
  return out;
}

/** Where a sequence's meetings came from, in words (a figure's hint), or undefined when there are none. */
export function meetingsWords(m: MeetingsFrom | undefined): string | undefined {
  if (!m || (!m.total && !m.cancelled)) return undefined;
  const parts = [
    m.arctic ? `${m.arctic} in Meetings` : null,
    m.call ? `${m.call} on a call` : null,
    m.callAndBooking ? `${m.callAndBooking} on a call and booked the same day` : null,
    m.recorded ? `${m.recorded} recorded by hand` : null,
  ].filter(Boolean);
  const said = parts.join(", ");
  if (!m.cancelled) return said;
  const gone = `${m.cancelled} ${m.cancelled === 1 ? "booking" : "bookings"} cancelled in Meetings, not counted`;
  return said ? `${said}; ${gone}` : gone;
}

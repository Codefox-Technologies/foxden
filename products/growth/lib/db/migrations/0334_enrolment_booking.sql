-- Outreach and Arctic (9 Dec 2026): a booking made through an outreach email's link, and what became of it. Arctic
-- tells the suite a booking was made (`arctic.meeting.booked`), moved (`arctic.meeting.moved`, its new start) or
-- cancelled (`arctic.meeting.cancelled`, by the guest or the host); the enrolment its reference names keeps the latest:
-- Arctic's meeting id, its state, and when each thing happened. A cancelled booking no longer counts under "Meetings
-- booked" and the person's page says so; the sequence stays stopped. Ids, times and enums only, never the guest.
ALTER TABLE enrolments ADD COLUMN booking jsonb CONSTRAINT enrolments_booking_check CHECK (
  booking IS NULL OR (
    jsonb_typeof(booking) = 'object'
    AND coalesce(booking ->> 'meeting_id', '') <> ''
    AND coalesce(booking ->> 'state', '') IN ('booked', 'moved', 'cancelled')
    AND (booking ->> 'state' <> 'cancelled' OR coalesce(booking ->> 'cancelled_by', '') IN ('guest', 'host'))
  )
);

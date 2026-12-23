-- Bookings made through a booking link Growth gave out (lib/booking): the `booking_link` field in a campaign's or a
-- journey's email, the Book a time block on a page, and outreach's own link. Arctic says each one once
-- (`arctic.meeting.booked`, its reference Growth's own) and what became of it (moved, cancelled); one row per booking,
-- keyed by Arctic's id for it, so the same event said twice changes nothing. A booking from an email names its reader;
-- one from a page names nobody (the visitor is not known to Growth), so its contact is null and it is only counted.
-- Results count the rows that are not cancelled, and a journey may start from one (`seen_at`, the order Growth heard
-- them in, is that reader's cursor).

CREATE TABLE link_bookings (
  meeting_id text PRIMARY KEY CONSTRAINT link_bookings_meeting_id_check CHECK (char_length(meeting_id) BETWEEN 1 AND 200),
  contact_id text REFERENCES contacts(id) ON DELETE CASCADE,
  source_kind text NOT NULL CONSTRAINT link_bookings_source_kind_check CHECK (source_kind IN ('campaign', 'journey', 'page', 'sequence')),
  source_id text NOT NULL CONSTRAINT link_bookings_source_id_check CHECK (char_length(source_id) <= 44),
  -- The carrier campaign whose email held the link, for a journey's booking.
  campaign_id text REFERENCES campaigns(id) ON DELETE SET NULL,
  state text NOT NULL DEFAULT 'booked' CONSTRAINT link_bookings_state_check CHECK (state IN ('booked', 'moved', 'cancelled')),
  booked_at timestamptz NOT NULL,
  starts_at timestamptz,
  changed_at timestamptz,
  cancelled_by text CONSTRAINT link_bookings_cancelled_by_check CHECK (cancelled_by IN ('guest', 'host')),
  seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX link_bookings_source_idx ON link_bookings (source_kind, source_id);
CREATE INDEX link_bookings_contact_idx ON link_bookings (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX link_bookings_seen_idx ON link_bookings (seen_at, meeting_id) WHERE contact_id IS NOT NULL;

-- A booking by a known reader is a touch of its own kind (revenue's list, 0263, restated with every value).
ALTER TABLE touches DROP CONSTRAINT touches_kind_check;
ALTER TABLE touches ADD CONSTRAINT touches_kind_check CHECK (kind IN ('visit', 'email_click', 'signup', 'referral', 'booking'));

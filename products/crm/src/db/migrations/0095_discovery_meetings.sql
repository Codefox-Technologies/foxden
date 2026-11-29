-- The Meetings box (Bastian's PRD of 5 October, section 4, Part B): one row per
-- discovery meeting, with what happened at it and what was decided after a
-- miss. Meetings were kept only as activity rows, which the calendar sync
-- deletes or overwrites, so a no-show, a reschedule or a cancellation left no
-- trace and no show rate could be worked out. Activity rows stay the timeline;
-- this table is the record that is never lost.
--
-- outcome, suggested_outcome, moved_by and next_step are text, not enums, so a
-- value can be added later without a migration (modules/meetings/rules lists
-- them). A lead, person or company being deleted only empties the link: the
-- meeting still happened.
--
-- A new, empty table: safe on a live database. Nothing is backfilled here.
CREATE TABLE discovery_meetings (
  id text PRIMARY KEY,
  lead_id text REFERENCES leads(id) ON DELETE SET NULL,
  contact_id text REFERENCES contacts(id) ON DELETE SET NULL,
  company_id text REFERENCES companies(id) ON DELETE SET NULL,
  -- When it starts.
  scheduled_at timestamptz NOT NULL,
  -- When the meeting was agreed, not when the row was written.
  booked_at timestamptz NOT NULL,
  -- The Google Calendar invite it came from, if any. A sync finds its row by
  -- it, so a second sync of the same invite never makes a second row.
  google_event_id text,
  -- The Arctic recording, once there is one.
  recall_meeting_id text,
  -- upcoming, sat, no_show, rescheduled, cancelled or not_recorded.
  outcome text NOT NULL DEFAULT 'upcoming',
  -- What Fennec's evidence suggests, waiting for a person to confirm it.
  suggested_outcome text,
  -- prospect or us (the seller), for a reschedule. For information only.
  moved_by text,
  -- After a no-show or a cancellation: rebook, nurture or drop_out.
  next_step text,
  rebook_task_id text REFERENCES tasks(id) ON DELETE SET NULL,
  -- The meeting that replaced this one.
  rescheduled_to_id text REFERENCES discovery_meetings(id) ON DELETE SET NULL,
  decided_by text REFERENCES users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX discovery_meetings_lead_idx ON discovery_meetings (lead_id);
CREATE INDEX discovery_meetings_company_idx ON discovery_meetings (company_id);
CREATE INDEX discovery_meetings_scheduled_idx ON discovery_meetings (scheduled_at);
CREATE INDEX discovery_meetings_event_idx ON discovery_meetings (google_event_id);

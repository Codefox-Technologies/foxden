-- Outreach meets scoring and journeys (round B, B6 step A9, DESIGN 13.6; B3's DESIGN 3.1).
--
-- A human reply to outreach and a tracked click that is not automatic become activity a score rule, a journey's
-- trigger, a wait and a condition read like any kind: `outreach_reply` (from the stored reply, never its words) and
-- `outreach_click` (from the click's event). And a journey's step may add the person to an outreach sequence.
--
-- The checks are widened NOT VALID (scoring's 0493 and round A's L10): this file runs in one transaction under the
-- DROP's exclusive lock, so it never reads the tables' rows; 0511 validates them in a transaction of its own.

ALTER TABLE contact_activity ADD COLUMN outreach_message_id text REFERENCES outreach_messages(id) ON DELETE CASCADE;
ALTER TABLE contact_activity ADD COLUMN outreach_event_id bigint REFERENCES outreach_events(id) ON DELETE CASCADE;

ALTER TABLE contact_activity DROP CONSTRAINT contact_activity_kind_check;
ALTER TABLE contact_activity ADD CONSTRAINT contact_activity_kind_check CHECK (kind IN ('email_open', 'email_click', 'signup', 'form_answer',
  'guide', 'survey_answer', 'unsubscribed', 'page_view', 'site_event', 'points', 'outreach_reply', 'outreach_click')) NOT VALID;
ALTER TABLE contact_activity ADD CONSTRAINT contact_activity_outreach_reply_ref CHECK ((kind = 'outreach_reply') = (outreach_message_id IS NOT NULL)) NOT VALID;
ALTER TABLE contact_activity ADD CONSTRAINT contact_activity_outreach_click_ref CHECK ((kind = 'outreach_click') = (outreach_event_id IS NOT NULL)) NOT VALID;
-- A person's manual points still come from no source row, outreach's included.
ALTER TABLE contact_activity DROP CONSTRAINT contact_activity_points_ref;
ALTER TABLE contact_activity ADD CONSTRAINT contact_activity_points_ref CHECK (kind <> 'points' OR num_nonnulls(email_event_id, signup_id,
  guide_request_id, survey_answer_id, consent_event_id, visit_id, outreach_message_id, outreach_event_id) = 0) NOT VALID;

-- One partial index per reference, so a cascade from a removed source row is an index lookup, never a scan.
CREATE INDEX contact_activity_outreach_message_idx ON contact_activity (outreach_message_id) WHERE outreach_message_id IS NOT NULL;
CREATE INDEX contact_activity_outreach_event_idx ON contact_activity (outreach_event_id) WHERE outreach_event_id IS NOT NULL;

-- A journey's step that adds the person to an outreach sequence.
ALTER TABLE journey_step_runs DROP CONSTRAINT journey_step_runs_kind_check;
ALTER TABLE journey_step_runs ADD CONSTRAINT journey_step_runs_kind_check
  CHECK (kind IN ('email', 'wait', 'branch', 'end', 'split', 'tag', 'topic_off', 'topic_on', 'field', 'notify', 'fennec_task', 'webhook', 'wait_for', 'outreach')) NOT VALID;

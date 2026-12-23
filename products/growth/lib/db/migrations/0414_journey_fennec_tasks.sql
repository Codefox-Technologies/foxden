-- Journeys and stages (round A, A4 DESIGN 4.6, 7.5 and 10.5): a journey's Task in Fennec step writes one row per
-- person per pass in the move (queued, its title and words filled from the contact then, the member's address when the
-- step names one), and journeys.fennec_tasks delivers the queued rows to Fennec's timeline in batches through the signed
-- door, where Fennec makes one task per row however often it is delivered. A row whose contact is erased goes with it.
-- Sent rows are kept 90 days (journeys' housekeeping); the step run keeps the count.
CREATE TABLE journey_fennec_tasks (
  id text PRIMARY KEY,
  journey_id text NOT NULL REFERENCES journeys(id),
  version_id text NOT NULL REFERENCES journey_versions(id),
  step_id text NOT NULL,
  enrolment_id text NOT NULL REFERENCES journey_enrolments(id),
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  fennec_contact_id text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  due_business_days integer NOT NULL CONSTRAINT journey_fennec_tasks_due_check CHECK (due_business_days BETWEEN 0 AND 30),
  assign_email text,
  state text NOT NULL CONSTRAINT journey_fennec_tasks_state_check CHECK (state IN ('queued', 'sent', 'skipped', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  queued_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  CONSTRAINT journey_fennec_tasks_once UNIQUE (enrolment_id, step_id)
);
CREATE INDEX journey_fennec_tasks_queued_idx ON journey_fennec_tasks (queued_at) WHERE state = 'queued';
CREATE INDEX journey_fennec_tasks_step_idx ON journey_fennec_tasks (journey_id, step_id);

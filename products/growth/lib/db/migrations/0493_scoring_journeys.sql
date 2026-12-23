-- Round B's scoring (B3 DESIGN 11, 4): the journeys' wait until step and their activity conditions.

-- Both checks are widened NOT VALID (review L4, round A's L10): this file runs in one transaction under the DROP's
-- exclusive lock, so it never reads the tables' rows; 0496 validates them, in a transaction of its own.

-- A wait until step's run: claimed when a person reaches it, finished with yes (did it) or no (not in time).
ALTER TABLE journey_step_runs DROP CONSTRAINT journey_step_runs_kind_check;
ALTER TABLE journey_step_runs ADD CONSTRAINT journey_step_runs_kind_check
  CHECK (kind IN ('email', 'wait', 'branch', 'end', 'split', 'tag', 'topic_off', 'topic_on', 'field', 'notify', 'fennec_task', 'webhook', 'wait_for')) NOT VALID;

-- A person waiting on what they do (or their score), woken by the activity hook and the scoring pass.
ALTER TABLE journey_enrolments DROP CONSTRAINT journey_enrolments_waiting_on_check;
ALTER TABLE journey_enrolments ADD CONSTRAINT journey_enrolments_waiting_on_check CHECK (waiting_on IN ('time', 'send', 'activity')) NOT VALID;
CREATE INDEX journey_enrolments_activity_idx ON journey_enrolments (contact_id) WHERE waiting_on = 'activity';

-- A live journey whose goal or exit reads activity: its people waiting on time are woken too, so the goal is read at once.
ALTER TABLE journeys ADD COLUMN reads_activity boolean NOT NULL DEFAULT false;
-- When such a person's wait ends, kept while what woke them early is read: the next move puts it back as their due time.
ALTER TABLE journey_enrolments ADD COLUMN resume_at timestamptz;

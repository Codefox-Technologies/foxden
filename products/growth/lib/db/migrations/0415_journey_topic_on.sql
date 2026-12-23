-- Journeys and stages (round A, A4; the owner's defaults ruling of 5 Dec 2026, audit row J1): a journey's step may put
-- people on a topic as existing customers (basis customer, the journey as the consent's source, so the record stays
-- true), never anyone who left that topic or is on the do-not-mail list. A workspace setting keeps the old way:
-- journeys_topics_off_only on, journeys only take people off topics. Off on every install.
ALTER TABLE journey_step_runs DROP CONSTRAINT journey_step_runs_kind_check;
ALTER TABLE journey_step_runs ADD CONSTRAINT journey_step_runs_kind_check
  CHECK (kind IN ('email', 'wait', 'branch', 'end', 'split', 'tag', 'topic_off', 'topic_on', 'field', 'notify', 'fennec_task', 'webhook'));

ALTER TABLE instance_settings ADD COLUMN journeys_topics_off_only boolean NOT NULL DEFAULT false;

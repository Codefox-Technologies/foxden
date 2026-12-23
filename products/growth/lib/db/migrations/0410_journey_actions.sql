-- Journeys and stages (round A, A4 DESIGN 4 and 10.1): a journey's steps may do things other than send an email or wait
-- or decide. The step kinds and outcomes they record are all named here at once, so a later step of the area adds no
-- change to these checks: a split (a path A or B by share), tag, take off a topic, set a field, tell a member, a task
-- in Fennec and a webhook. A split records the path a person took (lane_a, lane_b); an action records done, unchanged
-- (they had it already) or queued (a task or a post waits to go), else skipped or failed with a word in detail.
--
-- Taking people off a topic is the journey's doing, and the consent record says so: a new source, journey, whose
-- evidence names the journey, its version and the step (never the reader's own unsubscribe, which nobody undoes).

ALTER TABLE journey_step_runs DROP CONSTRAINT journey_step_runs_kind_check;
ALTER TABLE journey_step_runs ADD CONSTRAINT journey_step_runs_kind_check
  CHECK (kind IN ('email', 'wait', 'branch', 'end', 'split', 'tag', 'topic_off', 'field', 'notify', 'fennec_task', 'webhook'));

ALTER TABLE journey_step_runs DROP CONSTRAINT journey_step_runs_outcome_check;
ALTER TABLE journey_step_runs ADD CONSTRAINT journey_step_runs_outcome_check
  CHECK (outcome IN ('sent', 'skipped', 'failed', 'waited', 'yes', 'no', 'ended', 'lane_a', 'lane_b', 'done', 'unchanged', 'queued'));

ALTER TABLE consent_events DROP CONSTRAINT consent_events_source_check;
ALTER TABLE consent_events ADD CONSTRAINT consent_events_source_check
  CHECK (source IN ('member', 'agent', 'import', 'form', 'fennec', 'contact', 'journey'));

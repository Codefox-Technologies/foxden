-- Scoring (review L4, round A's L10): validates the two checks 0493 widened NOT VALID. In a transaction of its own, so
-- it reads every row of journey_step_runs and journey_enrolments under a lock that lets writes go on
-- (SHARE UPDATE EXCLUSIVE), never under 0493's exclusive one.
ALTER TABLE journey_step_runs VALIDATE CONSTRAINT journey_step_runs_kind_check;
ALTER TABLE journey_enrolments VALIDATE CONSTRAINT journey_enrolments_waiting_on_check;

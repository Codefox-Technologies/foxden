-- Outreach in scoring and journeys (B6 step A9): validates the checks 0510 widened NOT VALID. In a transaction of its
-- own, so it reads every row of contact_activity and journey_step_runs under a lock that lets writes go on
-- (SHARE UPDATE EXCLUSIVE), never under 0510's exclusive one.
ALTER TABLE contact_activity VALIDATE CONSTRAINT contact_activity_kind_check;
ALTER TABLE contact_activity VALIDATE CONSTRAINT contact_activity_outreach_reply_ref;
ALTER TABLE contact_activity VALIDATE CONSTRAINT contact_activity_outreach_click_ref;
ALTER TABLE contact_activity VALIDATE CONSTRAINT contact_activity_points_ref;
ALTER TABLE journey_step_runs VALIDATE CONSTRAINT journey_step_runs_kind_check;

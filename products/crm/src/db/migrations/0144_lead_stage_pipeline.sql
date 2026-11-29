-- Where outreach ends and pipeline begins, as a lead stage setting (PROC-04;
-- the configuration plan of 22 Oct). A touch (a call, an email, a LinkedIn
-- message) counts on the pipeline side when its person had a lead at a stage
-- flagged pipeline at the time; the line was the list of keys in
-- reporting/outbound-calls.ts. The flag is written here on the stages that list
-- named, by role: the meeting-booked, meeting-held and converted stages. That
-- is today's line on every instance and a neutral one for a fresh install, so
-- it takes no guard. An admin moves it with "Pipeline starts here" on a stage's
-- menu on the Leads board, or set_lead_stage.
--
-- Updates eight rows. To undo on a test database: UPDATE option_list_items SET
-- pipeline = false WHERE list = 'lead_stage'; production rolls back the image.
SET LOCAL lock_timeout = '5s';

UPDATE option_list_items
SET pipeline = role IN ('meeting_booked', 'meeting_held', 'converted')
WHERE list = 'lead_stage';

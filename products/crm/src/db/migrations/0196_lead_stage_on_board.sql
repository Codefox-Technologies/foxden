-- Which lead stages are worked on the Opportunities board is a tick on the
-- stage, "Worked on the Opportunities board" (PROC-14, DEAL-06; the re-scan
-- of 26 Oct, row B1). Until now the board's lead columns and the stages the
-- Leads bucket leaves out were two fixed keys, Discovery booked and Discovery
-- sat (modules/leads/discovery.ts, Bastian, 14 Oct).
--
-- Every running instance keeps exactly that: where a brand exists (Decision
-- 10), the meeting-booked and meeting-held stages are ticked. A fresh install
-- works every stage on the Leads page until an admin ticks one, on the
-- stage's menu on the Leads board or the Opportunities board, or with
-- set_lead_stage onBoard.
--
-- To undo on a test database: ALTER TABLE option_list_items DROP COLUMN
-- on_board; production rolls back the image.
SET LOCAL lock_timeout = '5s';

ALTER TABLE option_list_items ADD COLUMN on_board boolean NOT NULL DEFAULT false;

UPDATE option_list_items SET on_board = true
WHERE list = 'lead_stage' AND role IN ('meeting_booked', 'meeting_held')
  AND EXISTS (SELECT 1 FROM brands);

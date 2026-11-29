-- Which lead stages a lead converts to an opportunity from, as a stage setting
-- (PROC-02; the configuration plan of 22 Oct). The convert guard named one
-- stage, Discovery sat (modules/leads/service.ts), which is Codefox's process:
-- a lead becomes an opportunity once its discovery meeting has sat.
--
-- Codefox keeps exactly that, written here where this is Codefox's instance:
-- a brand exists and the codefox-services pipeline exists (Decision 10). Every
-- other instance, a fresh install among them, converts from any working stage
-- after the first one: attempted, reached, meeting booked and meeting held.
-- An admin changes either with "Can convert from here" on a stage's menu on
-- the Leads board, or set_lead_stage.
--
-- Updates eight rows. To undo on a test database: UPDATE option_list_items SET
-- converts = false WHERE list = 'lead_stage'; production rolls back the image.
SET LOCAL lock_timeout = '5s';

UPDATE option_list_items
SET converts = CASE
  WHEN EXISTS (SELECT 1 FROM brands) AND EXISTS (SELECT 1 FROM pipelines WHERE slug = 'codefox-services')
    THEN role = 'meeting_held'
  ELSE role IN ('attempted', 'reached', 'meeting_booked', 'meeting_held')
END
WHERE list = 'lead_stage';

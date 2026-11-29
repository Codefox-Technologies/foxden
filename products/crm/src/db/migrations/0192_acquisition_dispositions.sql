-- Why a prospect is dismissed is a list (configuration plan, Later, PART-18):
-- rows of option_list_items, renamed, moved, added to and archived with
-- "Edit list..." beside the reason picker on a prospect, and over MCP with
-- set_picklist_option. They were a closed enum in code
-- (acquisitionDispositionCategorySchema), so a team could not name its own.
--
-- The twelve reasons the code offered are written for every database, as 0136
-- wrote the call outcomes: they are generic prospecting reasons, and a
-- dismissal stored under one keeps its key and reads the same words. A fresh
-- install keeps prospecting off (Decision 6) until an admin turns it on.
--
-- The list check grows by one value, added to whatever the constraint holds
-- when this runs, so a migration that adds another list in the same release
-- keeps its own.
--
-- To undo on a test database: DELETE FROM option_list_items WHERE list =
-- 'acquisition_disposition', and drop the value from the check; production
-- rolls back the image instead.
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint
  WHERE conname = 'option_list_items_list_check' AND conrelid = 'option_list_items'::regclass;
  IF position('''acquisition_disposition''' IN def) = 0 THEN
    ALTER TABLE option_list_items DROP CONSTRAINT option_list_items_list_check;
    EXECUTE 'ALTER TABLE option_list_items ADD CONSTRAINT option_list_items_list_check '
      || replace(def, '::text])', '::text, ''acquisition_disposition''::text])');
  END IF;
END $$;

INSERT INTO option_list_items (list, key, label, position) VALUES
  ('acquisition_disposition', 'good_fit_no_contact', 'Good fit, no contact', 1),
  ('acquisition_disposition', 'good_fit_wrong_timing', 'Good fit, wrong timing', 2),
  ('acquisition_disposition', 'not_icp', 'Not ICP', 3),
  ('acquisition_disposition', 'too_small_no_budget', 'Too small / no budget', 4),
  ('acquisition_disposition', 'too_large_enterprise', 'Too large / enterprise', 5),
  ('acquisition_disposition', 'competitor_agency', 'Competitor / agency', 6),
  ('acquisition_disposition', 'staffing_recruitment', 'Staffing / recruitment', 7),
  ('acquisition_disposition', 'unsupported_market', 'Unsupported market', 8),
  ('acquisition_disposition', 'duplicate_company', 'Duplicate company', 9),
  ('acquisition_disposition', 'bad_identity', 'Bad identity', 10),
  ('acquisition_disposition', 'stale_evidence', 'Stale evidence', 11),
  ('acquisition_disposition', 'existing_relationship', 'Existing relationship', 12)
ON CONFLICT (list, key) DO NOTHING;

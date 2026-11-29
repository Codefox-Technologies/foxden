-- The channels a person logs by hand are a list (PROC-13, the configuration
-- plan's Day 8): rows of option_list_items, renamed, moved, added to and
-- archived with "Edit list..." beside the channel chips in a lead's Log
-- activity, and over MCP with set_picklist_option. They were five fixed chips
-- in code (call, email, linkedin, whatsapp, note), and log_outreach took only
-- linkedin.
--
-- The five are written for every database, as 0136 wrote the call outcomes:
-- the key is what an activity already stores as its channel, so every entry
-- logged before reads the same.
--
-- Which channels count as outreach on the Overview is each channel's role,
-- `outreach` ("Counted as outreach" in the same list). It was the
-- outreach_channels setting, a Settings-only checkbox, which is now the role's
-- other name, as lead_stage_labels is the lead stage list's. The roles copy
-- what the instance counts today: its stored setting, or the default (calls
-- and emails) where none was stored, so no number moves. A fresh install gets
-- the same default.
--
-- Both checks grow by one value, added to whatever they hold when this runs,
-- so a migration that adds another list or role in the same release keeps its
-- own.
--
-- To undo on a test database: DELETE FROM option_list_items WHERE list =
-- 'outreach_channel', and drop the value from both checks; production rolls
-- back the image instead.
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint
  WHERE conname = 'option_list_items_list_check' AND conrelid = 'option_list_items'::regclass;
  IF position('''outreach_channel''' IN def) = 0 THEN
    ALTER TABLE option_list_items DROP CONSTRAINT option_list_items_list_check;
    EXECUTE 'ALTER TABLE option_list_items ADD CONSTRAINT option_list_items_list_check '
      || replace(def, '::text])', '::text, ''outreach_channel''::text])');
  END IF;
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint
  WHERE conname = 'option_list_items_role_check' AND conrelid = 'option_list_items'::regclass;
  IF position('''outreach_channel''' IN def) = 0 THEN
    ALTER TABLE option_list_items DROP CONSTRAINT option_list_items_role_check;
    -- `def` is "CHECK (<expression>)": keep the expression, add this list's role beside it.
    EXECUTE 'ALTER TABLE option_list_items ADD CONSTRAINT option_list_items_role_check CHECK ('
      || substr(def, 7) || ' OR (list = ''outreach_channel'' AND role = ''outreach''))';
  END IF;
END $$;

INSERT INTO option_list_items (list, key, label, position) VALUES
  ('outreach_channel', 'call', 'Call', 1),
  ('outreach_channel', 'email', 'Email', 2),
  ('outreach_channel', 'linkedin', 'LinkedIn', 3),
  ('outreach_channel', 'whatsapp', 'WhatsApp', 4),
  ('outreach_channel', 'note', 'Note', 5)
ON CONFLICT (list, key) DO NOTHING;

-- The setting stored calls, emails and linkedin; the list's keys are call, email and linkedin.
UPDATE option_list_items SET role = 'outreach'
WHERE list = 'outreach_channel' AND role IS NULL
  AND key IN (
    SELECT CASE trim(part) WHEN 'calls' THEN 'call' WHEN 'emails' THEN 'email' ELSE trim(part) END
    FROM regexp_split_to_table(
      COALESCE((SELECT nullif(trim(value), '') FROM app_settings WHERE key = 'outreach_channels'), 'calls,emails'),
      '[,\s]+') AS part);

-- An admin can add a lead stage (the configuration plan of 22 Oct, Decision
-- 3). A lead's status was the lead_status enum, so its values were fixed by a
-- migration; it becomes text, held to the lead stage list (migration 0143) by
-- a foreign key, so a stage an admin adds is a status a lead can hold, and a
-- status nobody listed cannot be written. The key is what audit rows and
-- reports already hold, so no row changes.
--
-- The foreign key needs the list's name beside the key: status_list is a
-- generated column that always reads 'lead_stage'. option_list_items keeps
-- every key it ever had (a stage is archived, never deleted), so the key is
-- never refused for a lead that already holds it.
--
-- Rewrites leads (a few thousand rows at most) under the lock_timeout, and
-- drops the enum type. To undo on a test database: ALTER the column back to a
-- lead_status enum recreated with the eight keys, after dropping the key and
-- status_list; production rolls back the image AND this migration together,
-- since the old image casts to lead_status.
SET LOCAL lock_timeout = '5s';

ALTER TABLE leads ALTER COLUMN status DROP DEFAULT;
ALTER TABLE leads ALTER COLUMN status TYPE text USING status::text;
ALTER TABLE leads ALTER COLUMN status SET DEFAULT 'new';
ALTER TABLE leads ADD COLUMN status_list text NOT NULL GENERATED ALWAYS AS ('lead_stage') STORED;
ALTER TABLE leads
  ADD CONSTRAINT leads_status_on_list FOREIGN KEY (status_list, status) REFERENCES option_list_items (list, key);
DROP TYPE lead_status;

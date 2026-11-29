-- A record page laid out by the person reading it (Corwin, 23 Oct: "edit a
-- record page's layout where you read it", saved for me or for the team).
-- The team's layout stays the `record_layout` setting; this column holds a
-- person's own, in the same entries ("lead.notes", "-deal.forecast",
-- "company.sites@Places"), and only for the record types they changed. NULL
-- is the team's layout everywhere, so every account keeps what it sees today.
--
-- A nullable column with no default takes no rewrite. To undo on a test
-- database: ALTER TABLE users DROP COLUMN record_layout; production rolls
-- back the image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE users ADD COLUMN record_layout jsonb;

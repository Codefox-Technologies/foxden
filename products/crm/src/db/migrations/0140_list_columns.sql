-- Each person's own list columns (runtime configurability; Corwin, 21 Oct:
-- "every configuration has an MCP way"): which columns they see on the Leads,
-- Contacts, Companies and Partners lists and in what order, as
-- {"leads": {"order": [...], "off": [...]}, ...}
-- (modules/settings/list-columns.ts). Until now this was a cookie in one
-- browser, which no agent could read or set and which did not follow the
-- person to another machine.
--
-- NULL, or a list missing from the object, means the list's own columns (or
-- the old cookie, which the page still reads until the person next chooses),
-- so every list looks exactly as before. The team's word still wins:
-- hidden_columns and hidden_fields stay away whatever this says.
--
-- A nullable column with no default is a catalogue change, not a table
-- rewrite; the short lock timeout keeps a busy users table from queueing
-- sign-ins behind it. To undo on a test database:
-- ALTER TABLE users DROP COLUMN list_columns; production rolls back the
-- image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE users ADD COLUMN list_columns jsonb;

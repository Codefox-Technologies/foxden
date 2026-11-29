-- One person's own sidebar (runtime configurability; Corwin, 20 Oct: "order
-- the sidebar for yourself"): the pages in the order they put them within
-- each group, and the ones they hid from their rail, as
-- {"order": [...], "off": [...]} (modules/settings/pages.ts, readSidebarLayout).
--
-- NULL means the usual sidebar. Every existing row reads NULL, so
-- production's sidebar looks exactly as before. Hiding is per person and only
-- from the rail; the workspace's pages_off setting still decides what nobody
-- sees.
--
-- A nullable column with no default is a catalogue change, not a table
-- rewrite; the short lock timeout keeps a busy users table from queueing
-- sign-ins behind it. To undo on a test database:
-- ALTER TABLE users DROP COLUMN sidebar_layout; production rolls back the
-- image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE users ADD COLUMN sidebar_layout jsonb;

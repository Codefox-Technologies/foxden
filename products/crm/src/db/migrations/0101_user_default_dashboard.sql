-- The dashboard /dashboard opens for one person (runtime configuration v2;
-- Bastian's PRD of 5 Oct, section 6: "choose one as their default").
--
-- NULL means no choice of their own: /dashboard then opens the workspace's
-- default (the setting default_dashboard) or the built-in. Deleting a dashboard
-- clears it for everyone who chose it, through the foreign key.
--
-- A nullable column with no default is a catalogue change, not a table
-- rewrite, and every existing row reads NULL, so production's /dashboard opens
-- the built-in as today. The short lock timeout keeps a busy users table from
-- queueing sign-ins behind this. To undo on a test database:
-- ALTER TABLE users DROP COLUMN default_dashboard_id; production rolls back the
-- image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE users ADD COLUMN default_dashboard_id text REFERENCES dashboards(id) ON DELETE SET NULL;

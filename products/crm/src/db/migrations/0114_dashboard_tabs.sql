-- Tabs on a dashboard (runtime configurability; Anselm, 5 Oct: configurable
-- dashboards; Corwin, 16 Oct: dashboards catch up with Twenty): the dashboard's
-- named tabs in order, as [{"id": "tab_1", "name": "Pipeline"}, ...]
-- (modules/dashboards/spec.ts). Each widget names its tab in the widget list;
-- one that names none, or a tab that is gone, sits on the first.
--
-- An empty list is no tabs: the dashboard is one page, as every dashboard is
-- today, so every existing row reads exactly as before.
--
-- A constant default is a catalogue change, not a table rewrite; the short
-- lock timeout keeps a busy dashboards table from queueing page loads behind
-- it. To undo on a test database: ALTER TABLE dashboards DROP COLUMN tabs;
-- production rolls back the image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE dashboards ADD COLUMN tabs jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Save a dashboard as a template (configuration plan, Day 3 PR 6, REP-02).
-- A template a team makes is a dashboard row flagged is_template: "Save as
-- template" on a dashboard copies it into one, and New dashboard's "Start from"
-- lists the ones the viewer can see beside the templates Fennec ships, each
-- created through the copy path. Who sees a template is its visibility, as for
-- any dashboard.
--
-- /dashboard without a default used to open the Sales cycle dashboard, a
-- template in code. A fresh install now opens the built-in Sales overview, a
-- neutral starter, and an instance that already has data (a brand) and no
-- choice of its own keeps the Sales cycle dashboard as its default_dashboard
-- row: the value it opens today, so "a brand exists" is the guard (Decision 10).
-- A blank row meant the Sales cycle dashboard until now, so it is written too.
--
-- To undo on a test database: ALTER TABLE dashboards DROP COLUMN is_template,
-- and DELETE the default_dashboard row where value = 'sales_cycle' and
-- updated_by IS NULL; production rolls back the image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE dashboards ADD COLUMN is_template boolean NOT NULL DEFAULT false;

INSERT INTO app_settings (key, value)
SELECT 'default_dashboard', 'sales_cycle'
WHERE EXISTS (SELECT 1 FROM brands)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value WHERE app_settings.value = '';

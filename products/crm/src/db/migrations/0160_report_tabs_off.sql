-- Reports' tabs are the team's choice (REP-11, Corwin 22 Oct). The code showed
-- three of its six detailed lists on every instance (Calls, Sales cycle,
-- Engagement): Codefox hid Meetings (Bastian, 13 Oct) and Overview and Leads
-- (Dorian, 13 and 20 Oct). The product now shows every tab unless the setting
-- report_tabs_off names it, changed with the pencil beside the tabs.
--
-- Written for an instance that already has data (a brand) and no row of its
-- own, so every running instance shows the three tabs it showed before: it
-- preserves today's behaviour, which is the "a brand exists" guard (Decision
-- 10). A fresh install has no brand while migrations run, and shows them all.
--
-- Inserts into app_settings only; ON CONFLICT DO NOTHING keeps a row written
-- since. To undo on a test database: DELETE the key report_tabs_off where
-- updated_by IS NULL; production rolls back the image instead.
SET LOCAL lock_timeout = '5s';

INSERT INTO app_settings (key, value)
SELECT 'report_tabs_off', 'meetings,overview,leads'
WHERE EXISTS (SELECT 1 FROM brands)
ON CONFLICT (key) DO NOTHING;

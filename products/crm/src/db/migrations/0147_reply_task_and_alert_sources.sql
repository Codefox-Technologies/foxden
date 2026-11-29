-- Which new leads get the reply task and the pop-up, by the channel they came
-- in by (Corwin, 22 Oct, Decision 11), and who hears of a new partnership lead
-- (PART-14). The product's defaults are "website, referral" for both lists and
-- "admins" for partnership leads. An instance that already has data (a brand)
-- keeps what it does today, written here as rows: every channel but a CSV
-- import gets the task and the pop-up (an import already made no task, and its
-- one pop-up a row stops), and every member hears of a partnership lead. These
-- preserve any running instance's behaviour, so the guard is a brand alone
-- (Decision 10). A fresh install (no brand yet) gets the defaults.
--
-- Inserts into app_settings only; ON CONFLICT DO NOTHING keeps a row written
-- since. To undo on a test database: DELETE those three keys; production rolls
-- back the image instead.
SET LOCAL lock_timeout = '5s';

INSERT INTO app_settings (key, value)
SELECT v.key, v.value
FROM (VALUES
  ('reply_task_sources', 'website,outbound,referral,manual'),
  ('new_lead_alert_sources', 'website,outbound,referral,manual'),
  ('partner_lead_alerts', 'everyone')
) AS v(key, value)
WHERE EXISTS (SELECT 1 FROM brands)
ON CONFLICT (key) DO NOTHING;

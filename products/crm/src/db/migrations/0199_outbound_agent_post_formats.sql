-- The outbound agent is the team's own (configuration plan, Day 8, D3; INT-06).
-- Fennec read the agent's Slack posts by Codefox's SDR agent's heads, fixed in
-- code: a nightly "SDR · <weekday>", a weekly "SDR readout" and a "Pre-sit
-- page" per top-tier lead. How each kind begins is the setting
-- outbound_agent_post_formats now, changed beside the agent's Agent tag on
-- Settings, People, and over set_setting. A fresh install's is blank: its
-- agent's posts read as replies until the team says how they begin.
--
-- Codefox's instance (a brand and the codefox-services pipeline, Decision 10)
-- gets its agent's three heads, so every post reads as the same kind as
-- before. An instance that set its own keeps it.
--
-- To undo on a test database: DELETE FROM app_settings WHERE key =
-- 'outbound_agent_post_formats'. Production rolls back the image.
SET LOCAL lock_timeout = '5s';

INSERT INTO app_settings (key, value)
SELECT 'outbound_agent_post_formats', 'SDR ·;SDR readout;Pre-sit page'
WHERE EXISTS (SELECT 1 FROM brands)
  AND EXISTS (SELECT 1 FROM pipelines WHERE slug = 'codefox-services')
ON CONFLICT (key) DO NOTHING;

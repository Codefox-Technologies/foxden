-- Revenue, the defaults pass (row T13): remembered visits are kept until someone deletes them (null), as the benchmarks
-- keep site data; the daily sweep skips them. 1 to 25 months stays the setting on Settings, Site tracking (and
-- `set_tracking_rules`). The visitor and answer cookies follow it (25 months while visits are kept until deleted).
-- The card's default words no longer name a period, so Growth's default words are `default-2` from here.

ALTER TABLE revenue_settings ALTER COLUMN visits_keep_months DROP NOT NULL;
ALTER TABLE revenue_settings ALTER COLUMN visits_keep_months DROP DEFAULT;
UPDATE revenue_settings SET visits_keep_months = NULL WHERE id = 'default' AND visits_keep_months = 13 AND updated_by IS NULL;
ALTER TABLE revenue_settings ALTER COLUMN words_version SET DEFAULT 'default-2';
UPDATE revenue_settings SET words_version = 'default-2' WHERE id = 'default' AND words_version = 'default-1';

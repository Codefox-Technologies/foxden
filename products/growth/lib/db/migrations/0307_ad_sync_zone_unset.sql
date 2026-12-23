-- The daily sync's zone is the zone of the person who set it (DESIGN 3.7, review 1 N5): until someone saves one, it
-- is unset, the sync runs on UTC, and Settings, Ads offers the viewer's own zone.
ALTER TABLE ad_settings ALTER COLUMN sync_zone DROP NOT NULL;
ALTER TABLE ad_settings ALTER COLUMN sync_zone DROP DEFAULT;
UPDATE ad_settings SET sync_zone = NULL WHERE sync_zone = 'UTC';

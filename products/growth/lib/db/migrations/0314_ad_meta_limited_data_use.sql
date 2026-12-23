-- Meta's Limited Data Use (the defaults pass, 5 Dec 2026, row P1): not sent by default. A company that wants Meta to
-- limit how it uses the people sent to it (as some US states' laws ask) turns it on, on Settings, Ads or through
-- `update_ads_settings`; every batch of people added to a Meta list then carries Meta's processing option.
ALTER TABLE ad_settings ADD COLUMN meta_limited_data_use boolean NOT NULL DEFAULT false;

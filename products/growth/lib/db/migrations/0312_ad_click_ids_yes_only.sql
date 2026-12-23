-- Click ids from a Growth form are kept for every sign-up whose browser sends no Global Privacy Control, and for no one
-- who said no to ads (the defaults pass, 5 Dec 2026, row P7); whether a kept click is ever sent follows the conversion
-- rule. A workspace that keeps them only for people who said yes to ads turns this on, on Settings, Ads or through
-- `update_ads_settings`. This replaces 0301's "kept only for a person who said yes", which stays the setting's behaviour.
ALTER TABLE ad_settings ADD COLUMN click_ids_yes_only boolean NOT NULL DEFAULT false;

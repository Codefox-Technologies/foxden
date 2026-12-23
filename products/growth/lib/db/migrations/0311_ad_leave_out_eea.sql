-- Under a wider rule, people known to be in the EEA, the UK or Switzerland are sent like everyone else by default (the
-- defaults pass, 5 Dec 2026, row P2). A workspace that wants them sent only after a yes turns this on, on Settings,
-- Ads or through `update_ads_settings`. A released audience keeps the setting it was released under until a person
-- releases it again (turning it on applies at once).
ALTER TABLE ad_settings ADD COLUMN leave_out_eea boolean NOT NULL DEFAULT false;

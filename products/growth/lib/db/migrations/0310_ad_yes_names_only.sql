-- A yes to ads covers every connected platform by default (the defaults pass, 5 Dec 2026, row P5). A workspace that
-- wants a yes to cover only the platforms its words named turns this on, on Settings, Ads or through
-- `update_ads_settings`; a released audience keeps the setting it was released under until a person releases it again
-- (a narrowing applies at once).
ALTER TABLE ad_settings ADD COLUMN yes_names_only boolean NOT NULL DEFAULT false;

-- Revenue, the defaults pass (the owner's ruling of 5 Dec 2026): visitors in the European Union, the EEA and
-- Switzerland are told and counted at once, as everywhere else is, and may say no at any time. Asking them first stays
-- the region's other choice on Settings, Site tracking (and `set_tracking_rules`). The one row a person never changed
-- takes the new default.

ALTER TABLE revenue_settings ALTER COLUMN rule_eu SET DEFAULT 'tell';
UPDATE revenue_settings SET rule_eu = 'tell' WHERE id = 'default' AND rule_eu = 'ask' AND updated_by IS NULL;

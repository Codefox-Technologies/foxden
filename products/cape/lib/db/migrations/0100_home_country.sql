-- Cape, 0100: each tenant's home country, set in Settings → Calling.
--
-- Cape read a national number (no country code) as South African and let sales calls go to South African numbers only,
-- whatever country it was installed in. The home country now decides both: a national number is read in it, and sales
-- calls go to it. South Africa's consumer-protection sales hours still apply to every sales call to a South African
-- number. ZA for every tenant, so nothing changes until an admin picks another. Additive.
ALTER TABLE outbound_settings ADD COLUMN IF NOT EXISTS home_country text NOT NULL DEFAULT 'ZA';
ALTER TABLE outbound_settings DROP CONSTRAINT IF EXISTS outbound_settings_home_country_check;
ALTER TABLE outbound_settings ADD CONSTRAINT outbound_settings_home_country_check CHECK (home_country ~ '^[A-Z]{2}$');

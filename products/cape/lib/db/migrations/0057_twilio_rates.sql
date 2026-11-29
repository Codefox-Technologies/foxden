-- Cape Calls — 0057: Twilio's published outbound rates, declared (Twilio parity, 14 Oct 2026).
--
-- The first real Twilio outbound dial was refused `bounds` (budget): `call_rates` held Telnyx rows only, so a Twilio
-- call's termination was priced at the unrated bound (0.50/min, Telnyx's `max_destination_rate`) for the 2 h cap, over
-- the account's daily cap. These are Twilio's own published prices, read from its authenticated Pricing API on
-- 14 Oct 2026 at 10:38:15 UTC (`GET https://pricing.twilio.com/v2/Voice/Countries/{US,ZA}`), billed per started minute:
--   United States & Canada (`1`): 0.014 from anywhere;
--   South Africa from abroad: mobile 0.3749, every other SA destination 0.4725, Special Services 0.8925;
--   South Africa from a Twilio ZA number ("From Twilio-za"): mobile 0.0499, landline 0.0362.
-- The country-wide ZA row is the dearest (Special Services, 0.8925): Twilio has no outbound-profile ceiling like
-- Telnyx's, so the unrated 0.50 bound would not be a true bound there; mobile and landline rows are more specific.
-- Platform, conference, recording and browser charges keep their unrated bound (0.01/min, above Twilio's listed fees).
-- A billed rate replaces a declared one when its first bill arrives, as for Telnyx (0046).

INSERT INTO call_rates (driver, country, number_kind, origin, component, usd_per_min, increment_seconds, source, samples, observed_at, source_url, note) VALUES
  ('twilio', 'US', '*', '*', 'termination', 0.014, 60, 'declared', 0, '2026-10-14T10:38:15Z',
    'https://pricing.twilio.com/v2/Voice/Countries/US', 'Twilio published rate, Programmable Outbound Minute - United States & Canada'),
  ('twilio', 'ZA', '*', '*', 'termination', 0.8925, 60, 'declared', 0, '2026-10-14T10:38:15Z',
    'https://pricing.twilio.com/v2/Voice/Countries/ZA', 'Twilio published rate, dearest SA destination from abroad (Special Services 0.8925)'),
  ('twilio', 'ZA', 'mobile', '*', 'termination', 0.3749, 60, 'declared', 0, '2026-10-14T10:38:15Z',
    'https://pricing.twilio.com/v2/Voice/Countries/ZA', 'Twilio published rate, South Africa - Mobile, from abroad'),
  ('twilio', 'ZA', 'landline', '*', 'termination', 0.4725, 60, 'declared', 0, '2026-10-14T10:38:15Z',
    'https://pricing.twilio.com/v2/Voice/Countries/ZA', 'Twilio published rate, South Africa (geographic), from abroad'),
  ('twilio', 'ZA', 'mobile', 'local', 'termination', 0.0499, 60, 'declared', 0, '2026-10-14T10:38:15Z',
    'https://pricing.twilio.com/v2/Voice/Countries/ZA', 'Twilio published rate, South Africa - Mobile - From Twilio-za'),
  ('twilio', 'ZA', 'landline', 'local', 'termination', 0.0362, 60, 'declared', 0, '2026-10-14T10:38:15Z',
    'https://pricing.twilio.com/v2/Voice/Countries/ZA', 'Twilio published rate, South Africa - From Twilio-za')
ON CONFLICT (driver, country, number_kind, origin, component) DO NOTHING;

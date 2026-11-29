-- Cape Calls — 0059: Twilio's bill (tw-parity review I1, 14 Oct 2026).
--
-- 1. `reservations.settle_source` gains `rated`: a Twilio call's spend settled at the declared rate × the minutes Twilio
--    billed, while the Call resource's `price` is not posted yet. The settle pass keeps asking for the price for a day and,
--    once it is there, settles the reservation again as `billed` (`lib/executor/reservations.ts`). Before this, no Twilio
--    spend was ever settled from a bill: each held its 2 h maximum against the day's cap until a day later.
-- 2. Twilio's own fees, declared from its published US voice price list (read 14 Oct 2026): a conference seat 0.0018,
--    a recording 0.0025 and a Voice SDK (browser) minute 0.004 per minute. Until now they were priced at the unrated
--    0.01/min, so a Twilio call's bound was mostly unrated fees. Twilio has no per-leg platform charge; `platform` keeps
--    its unrated bound in the maximum, and a bill (the Call's price) covers it.

ALTER TABLE reservations DROP CONSTRAINT reservations_settle_source;
ALTER TABLE reservations ADD CONSTRAINT reservations_settle_source
  CHECK (settle_source IS NULL OR settle_source IN ('billed', 'rated', 'maximum', 'leg-ended', 'window'));

INSERT INTO call_rates (driver, country, number_kind, origin, component, usd_per_min, increment_seconds, source, samples, observed_at, source_url, note) VALUES
  ('twilio', '*', '*', '*', 'conference', 0.0018, 60, 'declared', 0, '2026-10-14T14:00:00Z',
    'https://www.twilio.com/en-us/voice/pricing/us', 'Twilio published fee, Conference per participant minute'),
  ('twilio', '*', '*', '*', 'recording', 0.0025, 60, 'declared', 0, '2026-10-14T14:00:00Z',
    'https://www.twilio.com/en-us/voice/pricing/us', 'Twilio published fee, Recording per minute'),
  ('twilio', '*', '*', '*', 'browser', 0.004, 60, 'declared', 0, '2026-10-14T14:00:00Z',
    'https://www.twilio.com/en-us/voice/pricing/us', 'Twilio published fee, Voice SDK (client) per minute')
ON CONFLICT (driver, country, number_kind, origin, component) DO NOTHING;

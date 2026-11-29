-- Cape Calls — 0046: South Africa's published outbound rates, declared (stage 3d follow-up; orchestrator ruling,
-- 11 Oct 2026: record Telnyx's published ZA rates now, keep the 2 h cap).
--
--  1. `call_rates.origin`: Telnyx prices a call by where it comes from as well as where it goes. Its public rate list
--     has, for every South African destination, a `local` row (`origination_prefixes: local`, a call from a South
--     African number: USD 0.028/min) and a row for everywhere else. Cape's line decides which applies: `local` when
--     the line's number is in the destination's country, `*` otherwise (`lib/outbound/billing.ts` `ratesFor`).
--  2. `call_rates.source_url`: where a declared rate was read.
--  3. The declared rows. Read from Telnyx's public, unauthenticated pricing API (the "machine readable" source its
--     pricing page names) on 11 Oct 2026 at 20:50:36 UTC:
--       GET https://api.telnyx.com/v2/pricing/products/elastic-sip-outbound?filter[country_iso]=ZA&page[size]=100
--     22 entries, every one billed in 60 s increments. Cape knows a number's kind (mobile, landline) but not its
--     network, so each row is the DEAREST of its kind — a bound, not an average:
--       mobile, from abroad: Mobile Telkom 0.23, Telkom SA 0.23, Vodacom 0.2301, Cellc Mobile 0.2881, MTN 0.2901,
--         Mobile Cellc 0.30 → 0.30;
--       landline, from abroad: Cape Town 0.1601, Johannesburg 0.1601, "South Africa" 0.1601, Fixed Olo 0.2886 → 0.2886;
--       either, from a South African number: 0.028 for every network.
--     "Special NGN" (0.69, 087 and other non-geographic numbers) is above the outbound profile's `max_destination_rate`
--     (0.50), so Telnyx refuses those calls; it gets no row and stays at the unrated bound.
--     A billed rate replaces a declared one when its first bill arrives (`settleReservations`).
--     The declared rows sit between the two markers below: the integration tests re-apply exactly that statement.

ALTER TABLE call_rates ADD COLUMN origin text NOT NULL DEFAULT '*';
ALTER TABLE call_rates ADD CONSTRAINT call_rates_origin CHECK (origin IN ('*', 'local'));
ALTER TABLE call_rates ADD COLUMN source_url text;
ALTER TABLE call_rates ADD CONSTRAINT call_rates_declared_has_source CHECK (source <> 'declared' OR (source_url IS NOT NULL AND observed_at IS NOT NULL));
ALTER TABLE call_rates DROP CONSTRAINT call_rates_pkey;
ALTER TABLE call_rates ADD PRIMARY KEY (driver, country, number_kind, origin, component);

-- declared:begin
INSERT INTO call_rates (driver, country, number_kind, origin, component, usd_per_min, increment_seconds, source, samples, observed_at, source_url, note) VALUES
  ('telnyx', 'ZA', 'mobile', '*', 'termination', 0.30, 60, 'declared', 0, '2026-10-11T20:50:36Z',
    'https://api.telnyx.com/v2/pricing/products/elastic-sip-outbound?filter[country_iso]=ZA&page[size]=100',
    'Telnyx published rate, dearest SA mobile network from a non-ZA number (Mobile Cellc 0.30; MTN 0.2901, Cellc 0.2881, Vodacom 0.2301, Telkom 0.23)'),
  ('telnyx', 'ZA', 'landline', '*', 'termination', 0.2886, 60, 'declared', 0, '2026-10-11T20:50:36Z',
    'https://api.telnyx.com/v2/pricing/products/elastic-sip-outbound?filter[country_iso]=ZA&page[size]=100',
    'Telnyx published rate, dearest SA landline from a non-ZA number (Fixed Olo 0.2886; Cape Town, Johannesburg 0.1601)'),
  ('telnyx', 'ZA', 'mobile', 'local', 'termination', 0.028, 60, 'declared', 0, '2026-10-11T20:50:36Z',
    'https://api.telnyx.com/v2/pricing/products/elastic-sip-outbound?filter[country_iso]=ZA&page[size]=100',
    'Telnyx published rate, every SA mobile network from a South African number (origination_prefixes: local)'),
  ('telnyx', 'ZA', 'landline', 'local', 'termination', 0.028, 60, 'declared', 0, '2026-10-11T20:50:36Z',
    'https://api.telnyx.com/v2/pricing/products/elastic-sip-outbound?filter[country_iso]=ZA&page[size]=100',
    'Telnyx published rate, every SA landline from a South African number (origination_prefixes: local)')
ON CONFLICT (driver, country, number_kind, origin, component) DO UPDATE SET usd_per_min = EXCLUDED.usd_per_min,
  increment_seconds = EXCLUDED.increment_seconds, source = EXCLUDED.source, samples = EXCLUDED.samples, observed_at = EXCLUDED.observed_at,
  source_url = EXCLUDED.source_url, note = EXCLUDED.note, updated_at = clock_timestamp();
-- declared:end

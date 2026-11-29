-- Cape Calls — 0060: a termination rate looked up from the provider's price list is labelled as such (tw-parity
-- REVIEW-2 m4, 14 Oct 2026). Twilio has no outbound ceiling, so a destination with no rate row is looked up in Twilio's
-- Pricing API in the background (`lib/outbound/billing.ts` `warmTerminationRate`, never inside a dial) and kept as a
-- `looked-up` row: told apart from a person's `declared` row, and read again after 30 days (`lib/outbound/rate-warm.ts`).
ALTER TABLE call_rates DROP CONSTRAINT call_rates_source;
ALTER TABLE call_rates ADD CONSTRAINT call_rates_source CHECK (source IN ('cdr', 'billed', 'declared', 'test', 'looked-up'));

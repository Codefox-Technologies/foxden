-- Cape Calls — 0081: what an outbound call sets aside is the price of THAT number for the call length an admin chose, and
-- the provider account's daily cap is an admin's setting (robust sweep, 20 Oct 2026).
--
-- Production's first real calls were refused "Not enough of today's call budget": every call reserved a 2 h call at the
-- DEAREST rate of its country (a UK mobile at the 1.0479/min of a premium prefix, about USD 128) against a provider
-- account cap of USD 25 hard-coded in `lib/executor/reservations.ts` and editable nowhere.
--
--  1. `outbound_settings.max_call_minutes`: the longest an outbound call may last (Admin → Calling; 5–240, default 60). It
--     is the provider's time limit on the customer's leg and the length every reservation prices. 240 is the most either
--     provider takes (Telnyx's TimeLimit refuses more than 14 400 s; Twilio's default limit is 4 h).
--  2. `outbound_settings.special_rate_numbers`: whether calls may go to special-rate numbers (shared-cost, universal access,
--     personal, pager and voicemail numbers). Off by default. Premium-rate numbers are refused always, by the admission.
--  3. `outbound_attempts.max_seconds`: the limit an attempt was dialled with, so the console's warning, the provider's
--     time limit and "may this call still be live?" all read the call's own limit when an admin changes it. Attempts
--     from before this migration were dialled under the old fixed 2 h (NULL reads as 7200).
--  4. `call_rate_prefixes`: the provider's price list, prefix by prefix (Twilio's Pricing API lists, per destination
--     country, each destination prefix's price and the origination prefixes it applies to). A dial is priced at the
--     entry its own number matches — the longest destination prefix, an entry for the calling line's own prefixes before
--     one for any origin — not at the dearest prefix of the country. Read in the background, never in a dial
--     (`lib/outbound/rate-warm.ts`); a list is read again after 30 days.
--  5. The country-wide `looked-up` rows go: each was the dearest prefix of its country (GB 1.0479, a premium prefix),
--     which priced a mobile at a premium rate. The engine's rate pass reads the prefix lists of every allowed country
--     within a minute of starting; until it has, a dial to that country is refused `rate_unavailable`, as for any
--     country with no price yet. Declared rows (0046, 0057, 0059) and billed rows stay: a bill still only raises a rate.
--  6. The provider account's daily `spend` cap: USD 25 was never anyone's choice on Twilio (a constant inherited from the
--     Telnyx profile's own limit), so Twilio rows still at it go to the new Twilio default, USD 100 — twice a client's
--     default USD 50 budget, so a client's own budget, not the shared account, is what binds first on a one-client install.
--     Telnyx rows keep USD 25: the outbound profile Cape sets up there stops at it by itself. An admin sets the cap in
--     Admin → Calling from now on (the cap stays the ledger's row, RSV-2; each change is access-logged).
--  7. Twilio has no outbound profile, so the profile scope's live-leg cap of 3 (the Telnyx profile's
--     `concurrent_call_limit`) never applied to it: Twilio profile rows still at 3 are tracked, not capped. A client's
--     own live-call limit (Admin → Calling) still binds.

ALTER TABLE outbound_settings ADD COLUMN max_call_minutes integer NOT NULL DEFAULT 60;
ALTER TABLE outbound_settings ADD CONSTRAINT outbound_settings_max_call CHECK (max_call_minutes BETWEEN 5 AND 240);
ALTER TABLE outbound_settings ADD COLUMN special_rate_numbers boolean NOT NULL DEFAULT false;

ALTER TABLE outbound_attempts ADD COLUMN max_seconds integer;
ALTER TABLE outbound_attempts ADD CONSTRAINT outbound_attempts_max_seconds CHECK (max_seconds IS NULL OR max_seconds BETWEEN 60 AND 14400);

CREATE TABLE call_rate_prefixes (
  driver text NOT NULL,
  country text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  destination_prefix text NOT NULL CHECK (destination_prefix ~ '^[0-9]{1,15}$'),
  -- The origination prefixes the price applies to (E.164 digits); empty: from any origin.
  origination text[] NOT NULL DEFAULT '{}',
  usd_per_min numeric(10, 6) NOT NULL CHECK (usd_per_min > 0 AND usd_per_min < 10),
  increment_seconds integer NOT NULL DEFAULT 60 CHECK (increment_seconds BETWEEN 1 AND 60),
  friendly_name text,
  source text NOT NULL DEFAULT 'looked-up' CHECK (source IN ('looked-up', 'test')),
  source_url text,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- The country too: one prefix can be listed by several countries (NANP's `1` by the US and Canada).
  PRIMARY KEY (driver, country, destination_prefix, origination)
);

DELETE FROM call_rates WHERE source = 'looked-up';

UPDATE reservation_scopes SET cap = 100 WHERE class = 'spend' AND scope_key LIKE 'account:twilio:%' AND cap = 25;
UPDATE reservation_scopes SET cap = NULL WHERE class = 'leg-concurrency' AND scope_key LIKE 'profile:twilio:%' AND cap = 3;

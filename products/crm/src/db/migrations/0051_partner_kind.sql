-- Partner kind (Partners referral scheme, Phase 1 — Bastian's decision #4).
--
-- Only `referral` partners introduce business, so the referral attribution and
-- payout surfaces are shown for them alone; `delivery` / `technology` partners
-- are relationships that never earn a referral commission.
--
-- Additive: NOT NULL DEFAULT 'referral' means every existing partner keeps the
-- full referral behaviour with no backfill (matches 0049's default pattern).

CREATE TYPE partner_kind AS ENUM ('referral', 'delivery', 'technology');

ALTER TABLE partners ADD COLUMN kind partner_kind NOT NULL DEFAULT 'referral';

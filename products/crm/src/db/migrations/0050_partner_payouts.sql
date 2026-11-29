-- Partner payout ledger (Partners referral scheme, Phase 1 — Bastian).
--
-- The authoritative record of what has actually been paid to a partner (PRD
-- §6.4, §9). One row per payment; a clawback (money recovered after a client
-- refund) is a NEGATIVE row against the same partner and deal, netted off their
-- next payment — never invoiced back. So the running balance can legitimately
-- sit negative between a clawback and the next payment.
--
--   net_paid = SUM(amount_centimes) per partner, grouped by CURRENCY and never
--              summed across currencies (Fennec holds no exchange rates).
--
-- Money is bigint minor units (serialised as strings at API boundaries). Both
-- FKs are ON DELETE RESTRICT: a partner or deal with payouts is a financial
-- record and cannot be deleted out from under it. Currency is copied from the
-- deal at entry time. Additive; no backfill.

CREATE TABLE partner_payouts (
  id text PRIMARY KEY,
  partner_id text NOT NULL REFERENCES partners(id) ON DELETE RESTRICT,
  deal_id text NOT NULL REFERENCES deals(id) ON DELETE RESTRICT,
  -- Minor units. Negative for a clawback.
  amount_centimes bigint NOT NULL,
  currency text NOT NULL,
  -- Value date. For a clawback, the date it was applied.
  paid_on date NOT NULL,
  reference text,
  notes text,
  created_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX partner_payouts_partner_idx ON partner_payouts(partner_id);
CREATE INDEX partner_payouts_deal_idx ON partner_payouts(deal_id);

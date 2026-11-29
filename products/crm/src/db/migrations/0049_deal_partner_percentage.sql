-- Per-deal agreed partner percentage (Partners referral scheme, Phase 1 — Bastian).
--
-- The partner's carve-out of the sales commission on a deal (PRD §4, §6.3):
--   commission pool   = the pool   (self-sourced; every partner deal is self-sourced)
--   partner_pct       + sales_residual = the pool
--   sales_residual    = pool - partner_pct   (DERIVED, never stored — storing it
--                                           would let the two drift apart)
--
-- 0.00 ≤ partner_pct ≤ the pool. The percentage is only *binding* once a human
-- confirms it (`partner_pct_confirmed_at` set), which is what makes 0% =
-- "genuinely agreed 0" distinguishable from "nobody has set the rate yet".
-- numeric, never float, to avoid rounding drift.
--
-- Additive; partner_pct is NOT NULL DEFAULT 0 (a deal always has a rate, it
-- just isn't confirmed until a human acts) — no backfill needed.

ALTER TABLE deals
  ADD COLUMN partner_pct numeric(5, 2) NOT NULL DEFAULT 0,
  ADD COLUMN partner_pct_confirmed_at timestamptz,
  ADD COLUMN partner_pct_confirmed_by text REFERENCES users(id) ON DELETE SET NULL;

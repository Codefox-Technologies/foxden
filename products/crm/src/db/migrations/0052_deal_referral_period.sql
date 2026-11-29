-- Referral period start (Partners referral scheme, Phase 1 — Bastian #1/#7).
--
-- The referral partner's commission is capped 12 months after Codefox first
-- collects revenue from the referred client. This records that start date on the
-- deal; the 12-month end is DERIVED (never stored), so the two can't drift.
--
-- Human-entered and nullable — a visible window, not an owed-calculator. The
-- commissionable base and collections remain Phase 2, so no backfill.

ALTER TABLE deals ADD COLUMN referral_revenue_started_on date;

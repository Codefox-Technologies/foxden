-- Partner payment profile (Partners referral scheme, Phase 1 — Bastian).
--
-- Three profile fields the referral scheme needs and the partners table did not
-- carry: when the relationship began (distinct from created_at and the agreement
-- sign date), and how the partner is paid (a bank/payee reference and free-text
-- terms). Email and phone are deliberately NOT added here — they live on the
-- linked contact, and duplicating them would create two places to be wrong.
--
-- Additive and all-nullable, no backfill (matches 0037–0040).

ALTER TABLE partners
  ADD COLUMN start_date date,
  ADD COLUMN payment_reference text,
  ADD COLUMN payment_notes text;

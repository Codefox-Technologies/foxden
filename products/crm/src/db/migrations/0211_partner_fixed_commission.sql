-- A partner can be paid a fixed amount per won deal, as well as a share
-- (PART-12; Corwin, 26 Oct, Day 8). Until now every partner earned a share of
-- the commission pool, agreed deal by deal. A partner now carries
-- commission_kind: 'share' (as today) or 'fixed', and for 'fixed' the amount
-- per won deal in minor units and its currency. A fixed partner's deals have
-- no share to agree: the amount is the agreement, and its payouts are
-- recorded in its currency.
--
-- Every partner that exists keeps what it does: the column is added with the
-- default 'share', which fills the existing rows, and 'share' is the default
-- for a new partner too. The amount columns are nullable, no default, and a
-- check keeps a fixed partner from having no amount. Catalogue changes on a
-- table of a handful of rows.
--
-- To undo on a test database: ALTER TABLE partners DROP COLUMN
-- commission_kind, DROP COLUMN commission_fixed_centimes, DROP COLUMN
-- commission_fixed_currency. Production rolls back the image.
SET LOCAL lock_timeout = '5s';

ALTER TABLE partners
  ADD COLUMN commission_kind text NOT NULL DEFAULT 'share'
    CONSTRAINT partners_commission_kind_ck CHECK (commission_kind IN ('share', 'fixed')),
  ADD COLUMN commission_fixed_centimes bigint,
  ADD COLUMN commission_fixed_currency text,
  ADD CONSTRAINT partners_commission_fixed_ck CHECK (
    commission_kind <> 'fixed' OR (commission_fixed_centimes > 0 AND commission_fixed_currency IS NOT NULL)
  );

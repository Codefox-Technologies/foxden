-- A partnership lead's kind, as a partner has one (0051): referral, delivery or
-- technology. Every existing lead is a referral lead, as every existing partner
-- was, and converting one now gives the partner the lead's kind rather than
-- always referral. The free-text partnership_nature stays as the why.
ALTER TABLE partner_leads ADD COLUMN kind partner_kind NOT NULL DEFAULT 'referral';

-- The test-record flag (0091) on a partnership lead too: a partnership lead an
-- admin flags, or one whose company is flagged, is left out of every figure and
-- still listed with its badge.
ALTER TABLE partner_leads ADD COLUMN is_test boolean NOT NULL DEFAULT false;

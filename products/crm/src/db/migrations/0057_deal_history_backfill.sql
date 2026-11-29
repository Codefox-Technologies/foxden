-- R2 backfill: existing deals never inherited their pre-conversion history.
-- When a lead converted, only the two rows written at the moment of conversion
-- got the deal id; the contact's prior activity (the discovery meeting and its
-- transcript, notes, completed tasks) kept deal_id NULL forever. So deal-scoped
-- reads — timeline(dealId), riskiest_deals, the prediction inputs — saw "zero
-- meetings" on deals that had a full discovery call behind them.
--
-- This applies the SAME rule as the forward fix in qualifyLead: attach each
-- deal-less, contact-scoped activity to the deal its conversion created,
-- resolved through the LEAD (leads.qualified_deal_id) so directly-created,
-- non-conversion deals are never credited. An activity belongs to the latest
-- converted lead for that contact whose lifetime had already begun when the
-- activity happened (created_at <= occurred_at) — the multi-deal case, where
-- activity in a later lead's era attaches to that later conversion.
--
-- Bounded exactly like the forward fix: only this lead's own era, and never a
-- sibling partnership workflow's rows (payload carries partnerLeadId).
-- Idempotent: touches deal_id IS NULL only, and only where such a lead exists.

UPDATE activities a
SET deal_id = l.qualified_deal_id
FROM leads l
WHERE a.deal_id IS NULL
  AND a.contact_id IS NOT NULL
  AND (a.payload IS NULL OR NOT (a.payload ? 'partnerLeadId'))
  AND l.contact_id = a.contact_id
  AND l.qualified_deal_id IS NOT NULL
  AND l.created_at <= a.occurred_at
  AND l.created_at = (
    SELECT max(l2.created_at)
    FROM leads l2
    WHERE l2.contact_id = a.contact_id
      AND l2.qualified_deal_id IS NOT NULL
      AND l2.created_at <= a.occurred_at
  );

-- Revenue (lib/revenue/credit-jobs.ts): a contact's Fennec id that changes makes the won deals of both ids due for credit.
--
-- 0268 marked only the new id's deals, and only when there was a new id. A person whose Fennec id was replaced or
-- cleared kept their touches in their old deals' credit until the night's credit_all (9 Dec 2026: the demo's two won
-- deals whose only person took another id). Now the old id's won deals are due too, and a cleared id marks them.

CREATE OR REPLACE FUNCTION contacts_fennec_credit_due() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.fennec_contact_id IS DISTINCT FROM OLD.fennec_contact_id THEN
    INSERT INTO deal_credit_due (deal_id)
      SELECT id FROM fennec_deals
      WHERE status = 'won'
        AND ((NEW.fennec_contact_id IS NOT NULL AND contact_fennec_ids @> ARRAY[NEW.fennec_contact_id])
          OR (OLD.fennec_contact_id IS NOT NULL AND contact_fennec_ids @> ARRAY[OLD.fennec_contact_id]))
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $$;

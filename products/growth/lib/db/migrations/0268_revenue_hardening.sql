-- Revenue, after its independent reviews (lib/revenue): what keeps a person's browser theirs and the credit right.
--
-- A sign-up's remembered browser waits here until the sign-up is confirmed (signup_joins): an unconfirmed submit never
-- joins a browser to a contact, and a sign-up's touch is written once it is confirmed. A visit is marked once it has
-- been made a touch (touched_at), so a visit folded into a same-day touch is never read again. A contact linked to a
-- Fennec contact later makes that person's won deals due for credit. The credit queue is read in order, and a
-- company's first won deal is found by an index.

CREATE TABLE signup_joins (
  signup_id text PRIMARY KEY REFERENCES form_signups(id) ON DELETE CASCADE,
  visitor_id text CONSTRAINT signup_joins_visitor_check CHECK (visitor_id ~ '^[A-Za-z0-9]{22}$'),
  made boolean NOT NULL DEFAULT false,
  pending boolean NOT NULL DEFAULT false
);

ALTER TABLE site_visits ADD COLUMN touched_at timestamptz;
CREATE INDEX site_visits_untouched_idx ON site_visits (id) WHERE touched_at IS NULL AND contact_id IS NOT NULL AND closed_at IS NOT NULL;
-- Visits already closed and joined were read by the earlier pass: they are done.
UPDATE site_visits SET touched_at = now() WHERE contact_id IS NOT NULL AND closed_at IS NOT NULL;

CREATE INDEX deal_credit_due_at_idx ON deal_credit_due (at, deal_id);
CREATE INDEX fennec_deals_company_won_idx ON fennec_deals (company_id, won_at) WHERE status = 'won' AND NOT is_test AND gone_at IS NULL;

CREATE FUNCTION contacts_fennec_credit_due() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.fennec_contact_id IS NOT NULL AND NEW.fennec_contact_id IS DISTINCT FROM OLD.fennec_contact_id THEN
    INSERT INTO deal_credit_due (deal_id)
      SELECT id FROM fennec_deals WHERE contact_fennec_ids @> ARRAY[NEW.fennec_contact_id] AND status = 'won'
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER contacts_fennec_credit_due AFTER UPDATE OF fennec_contact_id ON contacts FOR EACH ROW EXECUTE FUNCTION contacts_fennec_credit_due();

-- The credit job's own rewrite of a deal does not put that deal back in the queue (it sets growth.crediting).
CREATE OR REPLACE FUNCTION deal_credit_gone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('growth.crediting', true) = 'on' THEN RETURN NULL; END IF;
  INSERT INTO deal_credit_due (deal_id) SELECT DISTINCT g.deal_id FROM gone g JOIN fennec_deals d ON d.id = g.deal_id ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;

-- Revenue (lib/revenue/credit.ts, credit-jobs.ts): what each won deal is and how its value is shared between the
-- touches of its people, under each model. Made again for a deal when it changes (the deals reader marks it in
-- deal_credit_due), when its people gain a touch or lose one (the two triggers below mark it), and every night for all.
-- A touch's channel is not kept here: it is worked out when results are read, so a change of rules moves every figure.

CREATE TABLE deal_paths (
  deal_id text PRIMARY KEY REFERENCES fennec_deals(id) ON DELETE CASCADE,
  touches integer NOT NULL CONSTRAINT deal_paths_touches_check CHECK (touches >= 0),
  first_at timestamptz,
  last_at timestamptz,
  kind text NOT NULL CONSTRAINT deal_paths_kind_check CHECK (kind IN ('brought', 'helped', 'none')),
  computed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deal_paths_kind_idx ON deal_paths (kind);

CREATE TABLE deal_credit (
  deal_id text NOT NULL REFERENCES deal_paths(deal_id) ON DELETE CASCADE,
  model text NOT NULL CONSTRAINT deal_credit_model_check CHECK (model IN ('first', 'last', 'linear')),
  touch_id bigint NOT NULL REFERENCES touches(id) ON DELETE CASCADE,
  share numeric(9, 8) NOT NULL CONSTRAINT deal_credit_share_check CHECK (share > 0 AND share <= 1),
  value_minor numeric(24, 4),
  PRIMARY KEY (deal_id, model, touch_id)
);
CREATE INDEX deal_credit_touch_idx ON deal_credit (touch_id);
CREATE INDEX deal_credit_model_idx ON deal_credit (model, deal_id);

-- A touch that goes (a person stopped their visits being connected, was erased, or the keeping period ran out) takes
-- its credit rows with it; the deal is then due, so its shares are made again from what is left.
CREATE FUNCTION deal_credit_gone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO deal_credit_due (deal_id) SELECT DISTINCT g.deal_id FROM gone g JOIN fennec_deals d ON d.id = g.deal_id ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER deal_credit_gone AFTER DELETE ON deal_credit REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION deal_credit_gone();

-- A new touch of a person on a won deal, at or before its win, makes that deal due.
CREATE FUNCTION touches_credit_due() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO deal_credit_due (deal_id)
    SELECT DISTINCT d.id FROM made t JOIN contacts c ON c.id = t.contact_id
    JOIN fennec_deals d ON d.contact_fennec_ids @> ARRAY[c.fennec_contact_id] AND d.status = 'won' AND t.at <= d.won_at
    WHERE c.fennec_contact_id IS NOT NULL
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER touches_credit_due AFTER INSERT ON touches REFERENCING NEW TABLE AS made FOR EACH STATEMENT EXECUTE FUNCTION touches_credit_due();

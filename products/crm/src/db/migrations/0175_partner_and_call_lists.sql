-- The last three fixed lists become ordered option lists (the configuration
-- plan of 22 Oct, Day 4 PR 3, Decision 5; PART-08, PART-11, PROC-05, PROC-06):
-- a partnership lead's status, a partner's kind and a call's outcome. Each was
-- a Postgres enum, so its values were fixed by a migration; each becomes text
-- held to option_list_items by a foreign key, as the lead status did in 0146,
-- so an option an admin adds is a value a record can hold, and a value nobody
-- listed cannot be written. The keys are what rows, audit entries and reports
-- already hold, so no row changes.
--
-- What a value does is its role (0142's column, whose CHECK this widens in its
-- style; modules/settings/option-roles.ts holds the same pairs):
-- - partner_kind `earns`: a partner of this kind introduces business and earns
--   a referral commission. It replaces the code's `kind !== "referral"`.
-- - call_outcome `connected` (a conversation), `meeting` (a conversation that
--   booked a meeting), `no_contact` (nobody picked up), `wrong_number` (not the
--   person's number, so not even an attempt) and `do_not_contact` (picked up,
--   asked not to be called; not a conversation that moves a lead). An outcome
--   with no role does nothing automatic. The ten shipped outcomes get the role
--   that says what the code did with each, so no number moves.
-- - partner_lead_status `start`, `converted` and `disqualified`: where a
--   partnership lead begins and its two ends, which only Convert and
--   Disqualify write. One status a role; the rest are working statuses.
--
-- The rows of the two new lists are product rows, written on every database as
-- 0136's were: the words the screens showed. The kinds and statuses are not
-- Codefox's process but the product's (referral, delivery, technology), and
-- 0136 already wrote the call outcomes everywhere.
--
-- Rewrites calls (a few thousand rows), partners and partner_leads (dozens)
-- under the lock_timeout, and drops the three enum types. To undo on a test
-- database: ALTER each column back to its enum, recreated with the values
-- above, after dropping its foreign key and its *_list column, then DELETE the
-- two lists' rows, reset call_outcome's roles to NULL and put back 0171's
-- CHECKs. Production rolls back the image AND this migration together, since
-- the old image casts to the enums.
SET LOCAL lock_timeout = '5s';

ALTER TABLE option_list_items
  DROP CONSTRAINT option_list_items_list_check,
  ADD CONSTRAINT option_list_items_list_check
    CHECK (list IN ('call_outcome', 'disqualify_reason', 'lost_reason', 'document_kind', 'decision_topic', 'lead_stage', 'partner_lead_status', 'partner_kind')
      OR list LIKE 'milestone\_step:%' OR list LIKE 'paper\_kind:%'),
  DROP CONSTRAINT option_list_items_role_check,
  ADD CONSTRAINT option_list_items_role_check
    CHECK (role IS NULL
      OR (list = 'decision_topic' AND role = 'cumulative')
      OR (list = 'lead_stage' AND role IN ('start', 'attempted', 'reached', 'meeting_booked', 'meeting_held', 'converted', 'parked', 'disqualified'))
      OR (list = 'partner_kind' AND role = 'earns')
      OR (list = 'call_outcome' AND role IN ('connected', 'meeting', 'no_contact', 'wrong_number', 'do_not_contact'))
      OR (list = 'partner_lead_status' AND role IN ('start', 'converted', 'disqualified'))
      OR (list LIKE 'milestone\_step:%' AND role IN ('negotiation', 'won', 'lost'))
      OR (list LIKE 'paper\_kind:%' AND role = 'closes'));

-- One partnership-lead status a role, as one lead stage a role (0143).
CREATE UNIQUE INDEX option_list_items_one_partner_lead_role ON option_list_items (role)
  WHERE list = 'partner_lead_status' AND role IS NOT NULL;

INSERT INTO option_list_items (list, key, label, position, role) VALUES
  ('partner_lead_status', 'new', 'New', 1, 'start'),
  ('partner_lead_status', 'contacted', 'Contacted', 2, NULL),
  ('partner_lead_status', 'converted', 'Converted', 3, 'converted'),
  ('partner_lead_status', 'disqualified', 'Disqualified', 4, 'disqualified'),
  ('partner_kind', 'referral', 'Referral', 1, 'earns'),
  ('partner_kind', 'delivery', 'Delivery', 2, NULL),
  ('partner_kind', 'technology', 'Technology', 3, NULL)
ON CONFLICT (list, key) DO NOTHING;

UPDATE option_list_items SET role = CASE key
    WHEN 'call_connected' THEN 'connected'
    WHEN 'qualified_opportunity' THEN 'connected'
    WHEN 'disqualified' THEN 'connected'
    WHEN 'nurture' THEN 'connected'
    WHEN 'no_next_step_ghosted' THEN 'connected'
    WHEN 'meeting_booked' THEN 'meeting'
    WHEN 'busy' THEN 'no_contact'
    WHEN 'no_answer' THEN 'no_contact'
    WHEN 'wrong_number' THEN 'wrong_number'
    WHEN 'do_not_contact' THEN 'do_not_contact'
  END
WHERE list = 'call_outcome' AND role IS NULL;

ALTER TABLE calls ALTER COLUMN outcome TYPE text USING outcome::text;
ALTER TABLE calls ADD COLUMN outcome_list text NOT NULL GENERATED ALWAYS AS ('call_outcome') STORED;
ALTER TABLE calls
  ADD CONSTRAINT calls_outcome_on_list FOREIGN KEY (outcome_list, outcome) REFERENCES option_list_items (list, key);

ALTER TABLE partners ALTER COLUMN kind DROP DEFAULT;
ALTER TABLE partners ALTER COLUMN kind TYPE text USING kind::text;
ALTER TABLE partners ALTER COLUMN kind SET DEFAULT 'referral';
ALTER TABLE partners ADD COLUMN kind_list text NOT NULL GENERATED ALWAYS AS ('partner_kind') STORED;
ALTER TABLE partners
  ADD CONSTRAINT partners_kind_on_list FOREIGN KEY (kind_list, kind) REFERENCES option_list_items (list, key);

ALTER TABLE partner_leads ALTER COLUMN kind DROP DEFAULT;
ALTER TABLE partner_leads ALTER COLUMN kind TYPE text USING kind::text;
ALTER TABLE partner_leads ALTER COLUMN kind SET DEFAULT 'referral';
ALTER TABLE partner_leads ADD COLUMN kind_list text NOT NULL GENERATED ALWAYS AS ('partner_kind') STORED;
ALTER TABLE partner_leads
  ADD CONSTRAINT partner_leads_kind_on_list FOREIGN KEY (kind_list, kind) REFERENCES option_list_items (list, key);

ALTER TABLE partner_leads ALTER COLUMN status DROP DEFAULT;
ALTER TABLE partner_leads ALTER COLUMN status TYPE text USING status::text;
ALTER TABLE partner_leads ALTER COLUMN status SET DEFAULT 'new';
ALTER TABLE partner_leads ADD COLUMN status_list text NOT NULL GENERATED ALWAYS AS ('partner_lead_status') STORED;
ALTER TABLE partner_leads
  ADD CONSTRAINT partner_leads_status_on_list FOREIGN KEY (status_list, status) REFERENCES option_list_items (list, key);

DROP TYPE call_outcome;
DROP TYPE partner_kind;
DROP TYPE partner_lead_status;

-- Which disqualify reasons let a lead be reopened is the reason's role
-- (PROC-11, the configuration plan's Day 6), set with "Can reopen" in "Edit
-- list..." beside the disqualify reason picker or set_picklist_option. Until
-- now reopen_lead read fixed codes (no_response, no_decision_access) and, for
-- "other" or no code, English patterns in the free-text reason (a wrong
-- number, a switchboard, the person left).
--
-- The two codes keep reopening on every instance: that was the product's rule,
-- not one team's. On Codefox's instance (a brand and the codefox-services
-- pipeline, Decision 10) "other" reopens too, so the leads disqualified as
-- other for a wrong number or a switchboard (Bramble Wealth, Fernhill Car Hire, 20
-- Oct) can still be reopened; the patterns that kept a final-sounding "other"
-- closed are gone, and the person reopening still has to say what changed.
--
-- To undo on a test database: UPDATE option_list_items SET role = NULL WHERE
-- list = 'disqualify_reason'; then the CHECK as migration 0175 left it.
-- Production rolls back the image.
SET LOCAL lock_timeout = '5s';

ALTER TABLE option_list_items
  DROP CONSTRAINT option_list_items_role_check,
  ADD CONSTRAINT option_list_items_role_check
    CHECK (role IS NULL
      OR (list = 'decision_topic' AND role = 'cumulative')
      OR (list = 'disqualify_reason' AND role = 'reopens')
      OR (list = 'lead_stage' AND role IN ('start', 'attempted', 'reached', 'meeting_booked', 'meeting_held', 'converted', 'parked', 'disqualified'))
      OR (list = 'partner_kind' AND role = 'earns')
      OR (list = 'call_outcome' AND role IN ('connected', 'meeting', 'no_contact', 'wrong_number', 'do_not_contact'))
      OR (list = 'partner_lead_status' AND role IN ('start', 'converted', 'disqualified'))
      OR (list LIKE 'milestone\_step:%' AND role IN ('negotiation', 'won', 'lost'))
      OR (list LIKE 'paper\_kind:%' AND role = 'closes'));

UPDATE option_list_items SET role = 'reopens'
WHERE list = 'disqualify_reason' AND key IN ('no_response', 'no_decision_access') AND role IS NULL;

UPDATE option_list_items SET role = 'reopens'
WHERE list = 'disqualify_reason' AND key = 'other' AND role IS NULL
  AND EXISTS (SELECT 1 FROM brands)
  AND EXISTS (SELECT 1 FROM pipelines WHERE slug = 'codefox-services');

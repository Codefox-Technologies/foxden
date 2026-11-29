-- Ordered option lists (Anselm, 21 Oct: "an admin-editable ordered list for
-- stages, call outcomes and reasons"). Each row is one option of one list: the
-- key records store (never changes), the label people read, its place, and
-- whether pickers still offer it. An inactive option stays on the records that
-- hold it and in every report.
--
-- The lists were constants in code until now. Their values become rows here,
-- in the order and the words the screens already showed, so no instance
-- changes: call outcomes (a call's disposition, still the call_outcome enum,
-- so its options are renamed, moved and archived but not added) and
-- disqualify reasons (also why a lead drops out after a no-show). Lost reasons
-- start empty: an opportunity's loss stays free text until an admin adds one.
--
-- A new table takes no lock on any existing one. To undo on a test database:
-- DROP TABLE option_list_items; production rolls back the image instead.
SET LOCAL lock_timeout = '5s';

CREATE TABLE option_list_items (
  list text NOT NULL CHECK (list IN ('call_outcome', 'disqualify_reason', 'lost_reason')),
  key text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9_]{0,39}$'),
  label text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 60),
  position integer NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (list, key)
);

INSERT INTO option_list_items (list, key, label, position) VALUES
  ('call_outcome', 'call_connected', 'Call connected', 1),
  ('call_outcome', 'busy', 'Busy', 2),
  ('call_outcome', 'no_answer', 'No answer', 3),
  ('call_outcome', 'meeting_booked', 'Meeting booked', 4),
  ('call_outcome', 'do_not_contact', 'Do not contact', 5),
  ('call_outcome', 'wrong_number', 'Wrong number', 6),
  ('call_outcome', 'qualified_opportunity', 'Qualified opportunity', 7),
  ('call_outcome', 'disqualified', 'Disqualified', 8),
  ('call_outcome', 'nurture', 'Nurture', 9),
  ('call_outcome', 'no_next_step_ghosted', 'No next step / ghosted', 10),
  ('disqualify_reason', 'spam', 'Spam / not real', 1),
  ('disqualify_reason', 'not_a_fit', 'Not a fit', 2),
  ('disqualify_reason', 'no_budget', 'No budget', 3),
  ('disqualify_reason', 'wrong_timing', 'Wrong timing', 4),
  ('disqualify_reason', 'duplicate', 'Duplicate', 5),
  ('disqualify_reason', 'other', 'Other', 6),
  ('disqualify_reason', 'no_show_twice', 'No-show twice', 7),
  ('disqualify_reason', 'no_decision_access', 'No access to the decision maker', 8),
  ('disqualify_reason', 'no_urgency', 'No urgency', 9),
  ('disqualify_reason', 'no_response', 'No response', 10);

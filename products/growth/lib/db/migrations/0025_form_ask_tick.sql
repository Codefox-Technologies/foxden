-- No forced consent tick (the defaults pass, 5 Dec 2026): a form shows its consent wording above the button, and
-- pressing the button is the yes, recorded with the same evidence (the form, the words shown, the time, the request).
-- `ask_tick` keeps the old way per form: a box beside the wording that must be ticked before the form is sent.
--
-- Every form made before this keeps the tick it had (a live form's public parts change only by a person's hand); a
-- new form starts without one.

ALTER TABLE forms ADD COLUMN ask_tick boolean NOT NULL DEFAULT true;
ALTER TABLE forms ALTER COLUMN ask_tick SET DEFAULT false;
